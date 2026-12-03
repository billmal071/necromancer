/**
 * src/sandbox/runner.test.ts
 *
 * Unit tests and property-based tests for the Docker sandbox runner.
 *
 * The property-based suite checks that for any combination of inputs no
 * generated argv can contain --privileged, --network host, or a host-path
 * bind-mount pointing outside the target repo.
 */

import { describe, it, expect, vi } from 'vitest';
import * as fc from 'fast-check';
import {
  buildDockerArgv,
  runInSandbox,
  YARN_INSTALL_SCRIPT,
  type SandboxRunOptions,
  type SandboxRunResult,
  type DockerRunner,
} from './runner.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeOptions(overrides: Partial<SandboxRunOptions> = {}): SandboxRunOptions {
  return {
    repoPath: '/tmp/necromancer-abc123',
    image: 'node:22-slim',
    phase: 'build',
    ...overrides,
  };
}

function fakeRunner(result: Partial<SandboxRunResult> = {}): DockerRunner {
  return vi.fn(async (_argv: string[], _timeoutMs: number): Promise<SandboxRunResult> => ({
    exitCode: 0,
    stdout: '',
    stderr: '',
    durationMs: 42,
    timedOut: false,
    ...result,
  }));
}

// ---------------------------------------------------------------------------
// buildDockerArgv – structural checks
// ---------------------------------------------------------------------------

describe('buildDockerArgv', () => {
  it('starts with "run --rm"', () => {
    const argv = buildDockerArgv(makeOptions());
    expect(argv[0]).toBe('run');
    expect(argv[1]).toBe('--rm');
  });

  it('drops all capabilities', () => {
    const argv = buildDockerArgv(makeOptions());
    expect(argv).toContain('--cap-drop=ALL');
  });

  it('sets no-new-privileges', () => {
    const argv = buildDockerArgv(makeOptions());
    expect(argv).toContain('--security-opt=no-new-privileges');
  });

  it('runs as non-root user 1001:1001', () => {
    const argv = buildDockerArgv(makeOptions());
    expect(argv).toContain('--user=1001:1001');
  });

  it('mounts read-only root filesystem', () => {
    const argv = buildDockerArgv(makeOptions());
    expect(argv).toContain('--read-only');
  });

  it('provides a tmpfs at /tmp', () => {
    const argv = buildDockerArgv(makeOptions());
    const tmpfs = argv.find((a) => a.startsWith('--tmpfs='));
    expect(tmpfs).toBeDefined();
    expect(tmpfs).toMatch(/^--tmpfs=\/tmp:/);
  });

  it('applies default memory and cpu limits', () => {
    const argv = buildDockerArgv(makeOptions());
    expect(argv).toContain('--memory=2g');
    expect(argv).toContain('--cpus=1');
  });

  it('applies default pids-limit', () => {
    const argv = buildDockerArgv(makeOptions());
    expect(argv).toContain('--pids-limit=256');
  });

  it('respects custom limits', () => {
    const argv = buildDockerArgv(
      makeOptions({ limits: { memory: '256m', cpus: 0.5, pidsLimit: 128, timeoutMs: 60_000 } }),
    );
    expect(argv).toContain('--memory=256m');
    expect(argv).toContain('--cpus=0.5');
    expect(argv).toContain('--pids-limit=128');
  });

  it('mounts the repo at /work:rw', () => {
    const argv = buildDockerArgv(makeOptions({ repoPath: '/srv/sandbox/abc' }));
    const vol = argv.find((a) => a.startsWith('--volume='));
    expect(vol).toBe('--volume=/srv/sandbox/abc:/work:rw');
  });

  it('sets /work as the working directory', () => {
    const argv = buildDockerArgv(makeOptions());
    expect(argv).toContain('--workdir=/work');
  });

  it('places the image just before the phase command', () => {
    const argv = buildDockerArgv(makeOptions({ image: 'node:22-slim', phase: 'build' }));
    const imgIdx = argv.indexOf('node:22-slim');
    expect(imgIdx).toBeGreaterThan(0);
    // Tokens after image are the phase command
    expect(argv[imgIdx + 1]).toBe('npm');
  });

  describe('phase commands', () => {
    it('install → npm ci with a lockfile, npm install without one, scripts always disabled', () => {
      const argv = buildDockerArgv(makeOptions({ phase: 'install' }));
      const imgIdx = argv.indexOf('node:22-slim');
      const cmd = argv.slice(imgIdx + 1);
      expect(cmd.slice(0, 2)).toEqual(['sh', '-c']);
      expect(cmd).toHaveLength(3);
      expect(cmd[2]).toContain('npm ci --ignore-scripts');
      // After an upgrade the lockfile can be out of sync, so npm ci must fall back to npm install.
      expect(cmd[2]).toContain('npm ci --ignore-scripts || npm install --ignore-scripts');
      expect(cmd[2]).toContain('npm install --ignore-scripts');
      expect(cmd[2]).not.toMatch(/npm (ci|install)(?![^;]*--ignore-scripts)/);
    });

    it('build → npm run build', () => {
      const argv = buildDockerArgv(makeOptions({ phase: 'build' }));
      const imgIdx = argv.indexOf('node:22-slim');
      expect(argv.slice(imgIdx + 1)).toEqual(['npm', 'run', 'build']);
    });

    it('test → plain npm test, with CI=true in the environment and no Jest-only flag', () => {
      const argv = buildDockerArgv(makeOptions({ phase: 'test' }));
      const imgIdx = argv.indexOf('node:22-slim');
      expect(argv.slice(imgIdx + 1)).toEqual(['npm', 'test']);
      expect(argv).toContain('--env=CI=true');
    });
  });

  describe('network policy', () => {
    it('install phase uses bridge network (npm registry reachable)', () => {
      const argv = buildDockerArgv(makeOptions({ phase: 'install' }));
      expect(argv).toContain('--network=bridge');
    });

    it('build phase uses --network=none', () => {
      const argv = buildDockerArgv(makeOptions({ phase: 'build' }));
      expect(argv).toContain('--network=none');
    });

    it('test phase uses --network=none', () => {
      const argv = buildDockerArgv(makeOptions({ phase: 'test' }));
      expect(argv).toContain('--network=none');
    });
  });

  describe('input validation', () => {
    it('throws when repoPath is relative', () => {
      expect(() => buildDockerArgv(makeOptions({ repoPath: 'relative/path' }))).toThrow(
        /repoPath must be absolute/,
      );
    });

    it('throws when repoPath contains ..', () => {
      expect(() => buildDockerArgv(makeOptions({ repoPath: '/tmp/../etc' }))).toThrow(
        /repoPath must not contain/,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// runInSandbox – integration with injectable runner
// ---------------------------------------------------------------------------

describe('runInSandbox', () => {
  it('passes the constructed argv to the runner', async () => {
    const runner = fakeRunner();
    await runInSandbox(makeOptions({ phase: 'test' }), runner);

    expect(runner).toHaveBeenCalledOnce();
    const [argv] = (runner as ReturnType<typeof vi.fn>).mock.calls[0] as [string[], number];
    expect(argv).toContain('--network=none');
    expect(argv).toContain('--cap-drop=ALL');
  });

  it('passes the timeout from limits to the runner', async () => {
    const runner = fakeRunner();
    await runInSandbox(makeOptions({ limits: { timeoutMs: 30_000 } }), runner);

    const [, timeoutMs] = (runner as ReturnType<typeof vi.fn>).mock.calls[0] as [string[], number];
    expect(timeoutMs).toBe(30_000);
  });

  it('returns the result from the runner unchanged', async () => {
    const synthetic: SandboxRunResult = {
      exitCode: 1,
      stdout: 'build output',
      stderr: 'some error',
      durationMs: 999,
      timedOut: false,
    };
    const result = await runInSandbox(makeOptions(), fakeRunner(synthetic));
    expect(result).toEqual(synthetic);
  });

  it('reports timedOut:true when runner signals a timeout', async () => {
    const result = await runInSandbox(
      makeOptions(),
      fakeRunner({ exitCode: 1, timedOut: true, stderr: 'timed out' }),
    );
    expect(result.timedOut).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Property-based: security invariants
// ---------------------------------------------------------------------------

/**
 * Arbitrary absolute path: starts with '/', never contains '..'.
 * Uses printable ASCII slugs to keep paths realistic.
 */
const absolutePathArb = fc
  .array(fc.stringMatching(/^[a-zA-Z0-9_-]{1,20}$/), { minLength: 1, maxLength: 5 })
  .map((parts) => '/' + parts.join('/'));

const phaseArb = fc.constantFrom('install' as const, 'build' as const, 'test' as const);

const imageArb = fc.oneof(
  fc.constant('node:22-slim'),
  fc.constant('node:20-alpine'),
  fc.constant('node:18'),
);

const limitsArb = fc.record({
  memory: fc.oneof(fc.constant('256m'), fc.constant('512m'), fc.constant('1g')),
  cpus: fc.double({ min: 0.1, max: 4, noNaN: true }),
  pidsLimit: fc.integer({ min: 32, max: 1024 }),
  timeoutMs: fc.integer({ min: 10_000, max: 300_000 }),
});

const sandboxOptionsArb: fc.Arbitrary<SandboxRunOptions> = fc.record({
  repoPath: absolutePathArb,
  image: imageArb,
  phase: phaseArb,
  limits: fc.option(limitsArb, { nil: undefined }),
});

describe('property-based: security invariants', () => {
  it('never includes --privileged in the generated argv', () => {
    fc.assert(
      fc.property(sandboxOptionsArb, (opts) => {
        const argv = buildDockerArgv(opts);
        expect(argv).not.toContain('--privileged');
        // Also no --privileged=true style
        expect(argv.some((a) => a.startsWith('--privileged'))).toBe(false);
      }),
    );
  });

  it('never includes --network host or --network=host', () => {
    fc.assert(
      fc.property(sandboxOptionsArb, (opts) => {
        const argv = buildDockerArgv(opts);
        expect(argv).not.toContain('--network=host');
        expect(argv).not.toContain('--network host');
        // Check no flat token equals host after --network
        const netIdx = argv.findIndex((a) => a === '--network');
        if (netIdx !== -1) {
          expect(argv[netIdx + 1]).not.toBe('host');
        }
        const inlineNet = argv.find((a) => a.startsWith('--network='));
        if (inlineNet !== undefined) {
          expect(inlineNet).not.toBe('--network=host');
        }
      }),
    );
  });

  it('never adds a host-path bind-mount outside the target repoPath', () => {
    fc.assert(
      fc.property(sandboxOptionsArb, (opts) => {
        const argv = buildDockerArgv(opts);
        const mounts = argv.filter((a) => a.startsWith('--volume=') || a.startsWith('-v='));
        for (const mount of mounts) {
          // Format: --volume=<hostPath>:<containerPath>[:<options>]
          const spec = mount.replace(/^--volume=/, '').replace(/^-v=/, '');
          const colonIdx = spec.indexOf(':');
          const hostPath = colonIdx === -1 ? spec : spec.slice(0, colonIdx);
          // The only allowed host path is the repoPath itself.
          expect(hostPath).toBe(opts.repoPath);
        }
      }),
    );
  });

  it('always drops all capabilities', () => {
    fc.assert(
      fc.property(sandboxOptionsArb, (opts) => {
        const argv = buildDockerArgv(opts);
        expect(argv).toContain('--cap-drop=ALL');
      }),
    );
  });

  it('always sets no-new-privileges', () => {
    fc.assert(
      fc.property(sandboxOptionsArb, (opts) => {
        const argv = buildDockerArgv(opts);
        expect(argv).toContain('--security-opt=no-new-privileges');
      }),
    );
  });

  it('always runs as a non-root user', () => {
    fc.assert(
      fc.property(sandboxOptionsArb, (opts) => {
        const argv = buildDockerArgv(opts);
        const userFlag = argv.find((a) => a.startsWith('--user='));
        expect(userFlag).toBeDefined();
        // Must not be root (uid 0)
        expect(userFlag).not.toBe('--user=0');
        expect(userFlag).not.toBe('--user=0:0');
        expect(userFlag).not.toBe('--user=root');
      }),
    );
  });

  it('build and test phases always use --network=none', () => {
    const nonInstallOpts = sandboxOptionsArb.filter((o) => o.phase !== 'install');
    fc.assert(
      fc.property(nonInstallOpts, (opts) => {
        const argv = buildDockerArgv(opts);
        expect(argv).toContain('--network=none');
      }),
    );
  });

  it('always has a read-only root filesystem', () => {
    fc.assert(
      fc.property(sandboxOptionsArb, (opts) => {
        const argv = buildDockerArgv(opts);
        expect(argv).toContain('--read-only');
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// Yarn classic install phase
// ---------------------------------------------------------------------------

describe('yarn install phase', () => {
  const IMAGE = 'node:22-slim';
  const yarnArgv = () =>
    buildDockerArgv(makeOptions({ phase: 'install', packageManager: 'yarn' }));
  const npmArgv = () => buildDockerArgv(makeOptions({ phase: 'install' }));
  const commandOf = (argv: string[]) => argv.slice(argv.indexOf(IMAGE) + 1);

  it('runs the fixed yarn script via sh -c', () => {
    expect(commandOf(yarnArgv())).toEqual(['sh', '-c', YARN_INSTALL_SCRIPT]);
  });

  it('keeps every Docker flag identical to the npm install phase (only the command differs)', () => {
    const y = yarnArgv();
    const n = npmArgv();
    expect(y.slice(0, y.indexOf(IMAGE) + 1)).toEqual(n.slice(0, n.indexOf(IMAGE) + 1));
  });

  it('keeps the existing security flags and the bridge network for install', () => {
    const argv = yarnArgv();
    expect(argv).toContain('--network=bridge');
    expect(argv).toContain('--read-only');
    expect(argv).toContain('--tmpfs=/tmp:rw,noexec,nosuid,size=256m');
    expect(argv).toContain('--cap-drop=ALL');
    expect(argv).toContain('--security-opt=no-new-privileges');
    expect(argv).toContain('--user=1001:1001');
    expect(argv).toContain('--pids-limit=256');
    expect(argv).toContain('--memory=2g');
    expect(argv).toContain('--cpus=1');
    expect(argv).toContain('--workdir=/work');
    expect(argv.filter((a) => a.startsWith('--volume='))).toEqual([
      '--volume=/tmp/necromancer-abc123:/work:rw',
    ]);
    expect(argv.some((a) => a.startsWith('--privileged'))).toBe(false);
  });

  it('installs the pinned yarn into /tmp/y with scripts disabled', () => {
    expect(YARN_INSTALL_SCRIPT).toContain(
      'npm install --prefix /tmp/y --ignore-scripts --no-audit --no-fund yarn@1.22.22',
    );
  });

  it('runs yarn through node (the tmpfs is noexec) with --ignore-scripts on every call', () => {
    const calls =
      YARN_INSTALL_SCRIPT.match(/node \/tmp\/y\/node_modules\/yarn\/bin\/yarn\.js [^|)&]*/g) ?? [];
    expect(calls).toHaveLength(3);
    for (const c of calls) expect(c).toContain('--ignore-scripts');
    expect(calls[0]).toContain('--frozen-lockfile');
    expect(calls[1]).not.toContain('--frozen-lockfile');
    expect(calls[2]).toContain('--ignore-engines');
    // No bare `yarn install` that would need an executable on PATH.
    expect(YARN_INSTALL_SCRIPT).not.toMatch(/(^|[ (&|])yarn install/);
  });

  it('chains the launcher after the yarn install with && so a failed install fails the phase', () => {
    const idxInstall = YARN_INSTALL_SCRIPT.indexOf('--ignore-engines)');
    const idxLauncher = YARN_INSTALL_SCRIPT.indexOf('rm -f node_modules/.bin/yarn');
    expect(idxInstall).toBeGreaterThan(0);
    expect(idxLauncher).toBeGreaterThan(idxInstall);
    expect(YARN_INSTALL_SCRIPT.slice(idxInstall)).toMatch(/^--ignore-engines\) && /);
  });

  it('writes a launcher and a copy of yarn into the repo so build/test can call yarn', () => {
    expect(YARN_INSTALL_SCRIPT).toContain('cp -R /tmp/y/node_modules/yarn node_modules/.yarn-cli');
    expect(YARN_INSTALL_SCRIPT).toContain('#!/usr/bin/env node');
    expect(YARN_INSTALL_SCRIPT).toContain('require("/work/node_modules/.yarn-cli/bin/yarn.js");');
    expect(YARN_INSTALL_SCRIPT).toContain('chmod 755 node_modules/.bin/yarn');
    // Never write through a symlink left by a repo that depends on the yarn package.
    expect(YARN_INSTALL_SCRIPT.indexOf('rm -f node_modules/.bin/yarn')).toBeLessThan(
      YARN_INSTALL_SCRIPT.indexOf('> node_modules/.bin/yarn'),
    );
  });

  it('is a constant: no repo path or image is interpolated and no expansion syntax is used', () => {
    const a = buildDockerArgv(
      makeOptions({ phase: 'install', packageManager: 'yarn', repoPath: '/srv/a', image: 'node:18' }),
    );
    const b = buildDockerArgv(
      makeOptions({
        phase: 'install',
        packageManager: 'yarn',
        repoPath: '/srv/b-c_d',
        image: 'node:20-alpine',
      }),
    );
    expect(a[a.length - 1]).toBe(YARN_INSTALL_SCRIPT);
    expect(b[b.length - 1]).toBe(YARN_INSTALL_SCRIPT);
    expect(YARN_INSTALL_SCRIPT).not.toContain('/srv/');
    expect(YARN_INSTALL_SCRIPT).not.toContain('$');
    expect(YARN_INSTALL_SCRIPT).not.toContain('`');
  });

  it('packageManager yarn does not change build or test phases (still npm, still no network)', () => {
    const build = buildDockerArgv(makeOptions({ phase: 'build', packageManager: 'yarn' }));
    const test = buildDockerArgv(makeOptions({ phase: 'test', packageManager: 'yarn' }));
    expect(commandOf(build)).toEqual(['npm', 'run', 'build']);
    expect(commandOf(test)).toEqual(['npm', 'test']);
    expect(build).toContain('--network=none');
    expect(test).toContain('--network=none');
  });

  it('defaults to the npm install script', () => {
    expect(commandOf(npmArgv())[2]).toContain('npm ci --ignore-scripts');
    expect(commandOf(npmArgv())[2]).not.toContain('yarn');
  });
});

describe('tmpfs exec policy', () => {
  const base = { repoPath: '/tmp/necromancer-x', image: 'node:22' } as const;
  it('install and upgrade keep /tmp noexec (they have network)', () => {
    for (const phase of ['install', 'upgrade'] as const) {
      const argv = buildDockerArgv({ ...base, phase, ...(phase === 'upgrade' ? { upgradeArgs: ['npm', 'install', 'a@1.0.0', '--save', '--ignore-scripts'] } : {}) });
      expect(argv).toContain('--tmpfs=/tmp:rw,noexec,nosuid,size=256m');
      expect(argv).toContain('--network=bridge');
    }
  });
  it('build and test allow exec in /tmp, only with no network, nosuid kept', () => {
    for (const phase of ['build', 'test'] as const) {
      const argv = buildDockerArgv({ ...base, phase });
      expect(argv).toContain('--tmpfs=/tmp:rw,exec,nosuid,size=256m');
      expect(argv).toContain('--network=none');
      expect(argv).toContain('--cap-drop=ALL');
      expect(argv).toContain('--read-only');
    }
  });
});
