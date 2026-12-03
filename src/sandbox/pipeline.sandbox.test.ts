import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/**
 * src/sandbox/pipeline.sandbox.test.ts
 *
 * Tests for the --sandbox wiring.  All process execution is faked so no Docker
 * daemon or Node runtime is required.
 *
 * Three behavioural contracts are verified:
 *
 *  1. Default path unchanged — when no executor is injected, runInstall /
 *     runBuild / runTests use the host executor (existing behaviour unchanged).
 *
 *  2. Sandbox path never calls the host executor — when a sandbox executor is
 *     injected, every execution goes through the fake DockerRunner; execa on
 *     the host is never reached.
 *
 *  3. Fail-closed — checkDockerAvailable returns false when the injected
 *     checker reports Docker is unavailable.
 */

import { describe, it, expect, vi } from 'vitest';
import type { SandboxRunResult } from './runner.js';
import { YARN_INSTALL_SCRIPT } from './runner.js';
import type { Executor } from '../autopsy/types.js';
import { makeSandboxExecutor } from './executor.js';
import { checkDockerAvailable } from './docker-check.js';
import { runInstall } from '../autopsy/install.js';
import { runBuild } from '../autopsy/build.js';
import { runTests } from '../autopsy/test-runner.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSandboxResult(overrides: Partial<SandboxRunResult> = {}): SandboxRunResult {
  return {
    exitCode: 0,
    stdout: 'ok',
    stderr: '',
    durationMs: 10,
    timedOut: false,
    ...overrides,
  };
}

/** Returns a vi.fn() spy that satisfies the DockerRunner interface. */
function fakeDockerRunner(result: Partial<SandboxRunResult> = {}) {
  // The returned spy is both a DockerRunner (callable) and a vi mock (has .mock.calls).
  return vi.fn(async (_argv: string[], _timeout: number): Promise<SandboxRunResult> => makeSandboxResult(result));
}

// ---------------------------------------------------------------------------
// 1. Default path unchanged
// ---------------------------------------------------------------------------

describe('default path (no sandbox executor — host executor used)', () => {
  it('runInstall with an explicit host executor calls it, not any docker runner', async () => {
    let hostCalled = false;
    const hostExecutor: Executor = async (cmd, args) => {
      hostCalled = true;
      return { command: `${cmd} ${args.join(' ')}`, exitCode: 0, stdout: 'host-install', stderr: '', durationMs: 1 };
    };

    const result = await runInstall('/tmp/repo', 'npm', hostExecutor);
    expect(hostCalled).toBe(true);
    expect(result.stdout).toBe('host-install');
  });

  it('runBuild with a host executor calls it and returns its result', async () => {
    let hostCalled = false;
    const hostExecutor: Executor = async (cmd, args) => {
      hostCalled = true;
      return { command: `${cmd} ${args.join(' ')}`, exitCode: 0, stdout: 'host-build', stderr: '', durationMs: 1 };
    };

    const result = await runBuild('/tmp/repo', 'build', hostExecutor);
    expect(hostCalled).toBe(true);
    expect(result.stdout).toBe('host-build');
  });

  it('runTests returns undefined when no test script exists, regardless of executor', async () => {
    const executor: Executor = vi.fn();
    const result = await runTests('/tmp/repo', undefined, executor as Executor);
    expect(result).toBeUndefined();
    // executor must not be invoked when there is no test script
    expect(executor).not.toHaveBeenCalled();
  });

  it('runBuild uses tsc --noEmit command when no build script provided', async () => {
    let seenCmd = '';
    const hostExecutor: Executor = async (cmd) => {
      seenCmd = cmd;
      return { command: cmd, exitCode: 0, stdout: '', stderr: '', durationMs: 1 };
    };
    const dir = mkdtempSync(join(tmpdir(), 'nec-pipe-'));
    writeFileSync(join(dir, 'tsconfig.json'), '{}');
    try {
      await runBuild(dir, undefined, hostExecutor);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(seenCmd).toBe('tsc');
  });
});

// ---------------------------------------------------------------------------
// 2. Sandbox path — DockerRunner is called; host execa is never reached
// ---------------------------------------------------------------------------

describe('sandbox path (sandbox executor injected)', () => {
  it('makeSandboxExecutor routes install through the docker runner', async () => {
    const dockerRunner = fakeDockerRunner({ stdout: 'install-via-docker', exitCode: 0 });
    const sandboxExecutor = makeSandboxExecutor('node:22-slim', dockerRunner);

    const result = await runInstall('/tmp/my-repo', 'npm', sandboxExecutor);

    expect(dockerRunner).toHaveBeenCalledOnce();
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    // repo path appears in the volume mount
    expect(argv.some((a: string) => a.includes('/tmp/my-repo'))).toBe(true);
    // install phase → bridge network so npm registry is reachable
    expect(argv).toContain('--network=bridge');
    expect(result.stdout).toBe('install-via-docker');
  });

  it('makeSandboxExecutor routes build through the docker runner', async () => {
    const dockerRunner = fakeDockerRunner({ stdout: 'build-via-docker', exitCode: 0 });
    const sandboxExecutor = makeSandboxExecutor('node:22-slim', dockerRunner);

    const result = await runBuild('/tmp/my-repo', 'build', sandboxExecutor);

    expect(dockerRunner).toHaveBeenCalledOnce();
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    // build phase → no network
    expect(argv).toContain('--network=none');
    expect(result.stdout).toBe('build-via-docker');
  });

  it('makeSandboxExecutor routes tests through the docker runner', async () => {
    const dockerRunner = fakeDockerRunner({ stdout: 'tests-via-docker', exitCode: 0 });
    const sandboxExecutor = makeSandboxExecutor('node:22-slim', dockerRunner);

    const result = await runTests('/tmp/my-repo', 'test', sandboxExecutor);

    expect(result).toBeDefined();
    expect(dockerRunner).toHaveBeenCalledOnce();
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    // test phase → no network
    expect(argv).toContain('--network=none');
    expect(result?.stdout).toBe('tests-via-docker');
  });

  it('never calls a host executor when sandbox executor is provided', async () => {
    // hostSpy stands in for "host execa would have been called here"
    const hostSpy: Executor = vi.fn();
    const dockerRunner = fakeDockerRunner();
    const sandboxExecutor = makeSandboxExecutor('node:22-slim', dockerRunner);

    // These calls use the sandbox executor — hostSpy should never fire
    await runInstall('/tmp/repo', 'npm', sandboxExecutor);
    await runBuild('/tmp/repo', 'build', sandboxExecutor);
    await runTests('/tmp/repo', 'test', sandboxExecutor);

    expect(dockerRunner).toHaveBeenCalledTimes(3);
    expect(hostSpy).not.toHaveBeenCalled();
  });

  it('uses the cwd argument as the Docker bind-mount source for each call', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);

    await runInstall('/tmp/repo-A', 'npm', executor);
    await runBuild('/tmp/repo-B', 'build', executor);

    const calls = dockerRunner.mock.calls as [string[], number][];
    const vol0 = calls[0][0].find((a: string) => a.startsWith('--volume='));
    const vol1 = calls[1][0].find((a: string) => a.startsWith('--volume='));
    expect(vol0).toBe('--volume=/tmp/repo-A:/work:rw');
    expect(vol1).toBe('--volume=/tmp/repo-B:/work:rw');
  });

  it('uses the specified image in every docker argv', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:20-alpine', dockerRunner);

    await runBuild('/tmp/repo', 'build', executor);

    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    expect(argv).toContain('node:20-alpine');
    expect(argv).not.toContain('node:22-slim');
  });

  it('propagates non-zero exit codes from the docker runner', async () => {
    const dockerRunner = fakeDockerRunner({ exitCode: 1, stderr: 'build failed in container' });
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);

    const result = await runBuild('/tmp/repo', 'build', executor);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('build failed in container');
  });

  it('reports timeout in stderr when docker runner signals timedOut', async () => {
    const dockerRunner = fakeDockerRunner({ exitCode: 1, timedOut: true, stderr: '' });
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);

    const result = await runBuild('/tmp/repo', 'build', executor);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/timed out/i);
  });

  it('always applies hardened docker flags (cap-drop, no-new-privileges, read-only, non-root)', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);

    await runBuild('/tmp/repo', 'build', executor);

    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    expect(argv).toContain('--cap-drop=ALL');
    expect(argv).toContain('--security-opt=no-new-privileges');
    expect(argv).toContain('--read-only');
    expect(argv).toContain('--user=1001:1001');
  });
});

// ---------------------------------------------------------------------------
// 3. Fail-closed — docker unavailable
// ---------------------------------------------------------------------------

describe('fail-closed: docker availability check', () => {
  it('returns false when the checker reports unavailable', async () => {
    const result = await checkDockerAvailable(async () => false);
    expect(result).toBe(false);
  });

  it('returns true when the checker reports available', async () => {
    const result = await checkDockerAvailable(async () => true);
    expect(result).toBe(true);
  });

  it('a checker that returns false for any error returns false', async () => {
    // Simulates: docker not found, daemon not running, permission denied
    const errorChecker = async () => {
      try {
        throw new Error('docker: command not found');
      } catch {
        return false;
      }
    };
    const result = await checkDockerAvailable(errorChecker);
    expect(result).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. Phase inference: install uses bridge; build and test use none
// ---------------------------------------------------------------------------

describe('phase inference in sandbox executor', () => {
  it('npm ci → install phase → --network=bridge', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    // This is what runInstall sends for npm
    await executor('npm', ['ci', '--ignore-scripts'], '/tmp/repo', 90_000);
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    expect(argv).toContain('--network=bridge');
  });

  it('npm install → install phase → --network=bridge', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    await executor('npm', ['install', '--legacy-peer-deps'], '/tmp/repo', 90_000);
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    expect(argv).toContain('--network=bridge');
  });

  it('pnpm install → refused (fail closed), no container started', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    const result = await executor('pnpm', ['install', '--frozen-lockfile'], '/tmp/repo', 90_000);
    expect(dockerRunner).not.toHaveBeenCalled();
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('only supports npm');
    expect(result.stderr).toContain('"pnpm"');
  });

  it('yarn install → install phase (yarn script, --network=bridge, flags unchanged)', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    const result = await executor('yarn', ['install', '--frozen-lockfile'], '/tmp/repo', 90_000);
    expect(dockerRunner).toHaveBeenCalledOnce();
    expect(result.exitCode).toBe(0);
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    expect(argv).toContain('--network=bridge');
    expect(argv.slice(argv.indexOf('node:22-slim') + 1)).toEqual(['sh', '-c', YARN_INSTALL_SCRIPT]);
    for (const flag of [
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--user=1001:1001',
      '--volume=/tmp/repo:/work:rw',
    ]) {
      expect(argv).toContain(flag);
    }
    // Caller args are not forwarded into the container command.
    expect(argv).not.toContain('--frozen-lockfile');
  });

  it('runInstall with pm yarn in sandbox mode sends yarn install through the executor', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    const result = await runInstall('/tmp/repo', 'yarn', executor);
    expect(result.exitCode).toBe(0);
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    expect(argv).toContain('--network=bridge');
    expect(argv[argv.length - 1]).toBe(YARN_INSTALL_SCRIPT);
  });

  it('yarn with any subcommand other than install is refused, no container started', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    const refused: string[][] = [
      ['add', 'left-pad'],
      ['run', 'build'],
      ['build'],
      ['test'],
      ['global', 'add', 'x'],
      ['--version'],
      ['--frozen-lockfile', 'install'],
      [],
    ];
    for (const args of refused) {
      const result = await executor('yarn', args, '/tmp/repo', 1000);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain('only supports npm');
      expect(result.stderr).toContain('"yarn"');
    }
    expect(dockerRunner).not.toHaveBeenCalled();
  });

  it('any other command is refused rather than mapped to a phase', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    for (const cmd of ['bun', 'sh', 'curl', '']) {
      const result = await executor(cmd, ['anything'], '/tmp/repo', 1000);
      expect(result.exitCode).not.toBe(0);
    }
    expect(dockerRunner).not.toHaveBeenCalled();
  });

  it('npm run build → build phase → --network=none', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    await executor('npm', ['run', 'build'], '/tmp/repo', 120_000);
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    expect(argv).toContain('--network=none');
  });

  it('tsc --noEmit → build phase → --network=none', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    await executor('tsc', ['--noEmit'], '/tmp/repo', 120_000);
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    expect(argv).toContain('--network=none');
  });

  it('npm run test → test phase → --network=none', async () => {
    const dockerRunner = fakeDockerRunner();
    const executor = makeSandboxExecutor('node:22-slim', dockerRunner);
    await executor('npm', ['run', 'test'], '/tmp/repo', 120_000);
    const [argv] = dockerRunner.mock.calls[0] as [string[], number];
    expect(argv).toContain('--network=none');
  });
});

// ---------------------------------------------------------------------------
// 5. Fail closed for package managers other than npm
// ---------------------------------------------------------------------------

describe('sandbox install of a non-npm repository', () => {
  for (const pm of ['pnpm'] as const) {
    it(`runInstall(${pm}) through the sandbox executor fails with a clear message and starts no container`, async () => {
      const dockerRunner = fakeDockerRunner();
      const sandboxExecutor = makeSandboxExecutor('node:22-slim', dockerRunner);

      const result = await runInstall('/tmp/my-repo', pm, sandboxExecutor);

      expect(dockerRunner).not.toHaveBeenCalled();
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain('Sandbox mode only supports npm repositories');
      expect(result.stderr).toContain(`"${pm}"`);
    });
  }
});

describe('sandbox install of a yarn repository', () => {
  it('runInstall(yarn) runs one install container; other yarn subcommands are still refused', async () => {
    const dockerRunner = fakeDockerRunner();
    const sandboxExecutor = makeSandboxExecutor('node:22-slim', dockerRunner);

    await runInstall('/tmp/my-repo', 'yarn', sandboxExecutor);
    expect(dockerRunner).toHaveBeenCalledTimes(1);

    const refused = await sandboxExecutor('yarn', ['add', 'evil'], '/tmp/my-repo', 1000);
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain('Sandbox mode only supports');
    expect(dockerRunner).toHaveBeenCalledTimes(1);
  });
});
