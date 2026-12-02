/**
 * src/rite/upgrade.host.test.ts
 *
 * Host-path behaviour of applyUpgrade (no executor injected):
 *  - npm_config_userconfig and npm_config_globalconfig are set in the child
 *    environment, to two DIFFERENT nonexistent paths.
 *  - A non-zero exit, a missing exit code and a timeout are reported as failures
 *    and are never treated as a successful upgrade.
 *
 * All process execution is faked.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AutopsyReport, StepResult } from '../autopsy/types.ts';

vi.mock('execa');
vi.mock('../autopsy/install.js');
vi.mock('../autopsy/build.js');
vi.mock('../autopsy/test-runner.js');
vi.mock('../autopsy/detect-stack.js');
vi.mock('node:fs/promises');

function makeReport(): AutopsyReport {
  return {
    repoUrl: 'https://github.com/owner/repo',
    clonedAt: new Date().toISOString(),
    nodeVersion: 'v22.0.0',
    packageManager: 'npm',
    install: { command: 'npm install', exitCode: 1, stdout: '', stderr: 'err', durationMs: 10 },
    build: { command: 'npm run build', exitCode: 1, stdout: '', stderr: 'err', durationMs: 10 },
    dependencyIssues: [{ name: 'lodash', pinned: '4.0.0', latest: '4.17.21', deprecated: false }],
    lastCommit: { sha: 'abc', date: '2024-01-01T00:00:00Z' },
    repoAgeMonths: 12,
    status: 'install-failed',
    sandboxPath: '/tmp/sandbox',
  };
}

function failStep(): StepResult {
  return { command: 'cmd', exitCode: 1, stdout: '', stderr: 'fail', durationMs: 10 };
}

async function setup() {
  const { execa } = await import('execa');
  const { detectStack } = await import('../autopsy/detect-stack.js');
  const { runInstall } = await import('../autopsy/install.js');
  const { runBuild } = await import('../autopsy/build.js');
  const { runTests } = await import('../autopsy/test-runner.js');
  const { writeFile } = await import('node:fs/promises');
  vi.mocked(detectStack).mockResolvedValue({ hasPackageJson: true, packageManager: 'npm', buildScript: 'build', testScript: 'test' });
  vi.mocked(runInstall).mockResolvedValue(failStep());
  vi.mocked(runBuild).mockResolvedValue(failStep());
  vi.mocked(runTests).mockResolvedValue(undefined);
  vi.mocked(writeFile).mockResolvedValue(undefined);
  const { runRite } = await import('./runner.ts');
  return { execa: vi.mocked(execa), runInstall: vi.mocked(runInstall), runRite };
}

describe('host applyUpgrade: npm config isolation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('sets userconfig and globalconfig to two different nonexistent paths', async () => {
    const { execa, runRite } = await setup();
    execa.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' } as never);

    await runRite(makeReport(), { budget: { maxSteps: 1 } });

    const call = execa.mock.calls.find(([cmd, args]) => cmd === 'npm' && Array.isArray(args) && args[0] === 'install');
    expect(call).toBeDefined();
    const options = (call as unknown as unknown[])[2] as { env?: Record<string, string> };
    const user = options.env?.['npm_config_userconfig'];
    const global = options.env?.['npm_config_globalconfig'];
    expect(user).toBe('/nonexistent/user.npmrc');
    expect(global).toBe('/nonexistent/global.npmrc');
    expect(user).not.toBe(global);
  });

  it('still passes --ignore-scripts', async () => {
    const { execa, runRite } = await setup();
    execa.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' } as never);

    await runRite(makeReport(), { budget: { maxSteps: 1 } });

    const call = execa.mock.calls.find(([cmd, args]) => cmd === 'npm' && Array.isArray(args) && args[0] === 'install');
    expect(call![1]).toContain('--ignore-scripts');
  });
});

describe('host applyUpgrade: failures are reported, not ignored', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('a non-zero exit is an error: install/build are not re-run and the step is not timedOut', async () => {
    const { execa, runInstall, runRite } = await setup();
    execa.mockResolvedValue({ exitCode: 1, stdout: '', stderr: 'npm ERR! ETARGET no matching version' } as never);

    const result = await runRite(makeReport(), { budget: { maxSteps: 1 } });

    expect(runInstall).not.toHaveBeenCalled();
    expect(result.stepsExecuted).toHaveLength(1);
    const outcome = result.stepsExecuted[0]!;
    expect(outcome.timedOut).toBe(false);
    expect(outcome.install.exitCode).not.toBe(0);
    expect(outcome.install.stderr).toContain('ETARGET');
    expect(result.status).toBe('budget-exhausted');
  });

  it('a missing exit code (killed by signal) is an error, not success', async () => {
    const { execa, runInstall, runRite } = await setup();
    execa.mockResolvedValue({ exitCode: undefined, timedOut: false, signal: 'SIGKILL', stdout: '', stderr: '' } as never);

    const result = await runRite(makeReport(), { budget: { maxSteps: 1 } });

    expect(runInstall).not.toHaveBeenCalled();
    expect(result.stepsExecuted[0]!.timedOut).toBe(false);
    expect(result.stepsExecuted[0]!.install.exitCode).not.toBe(0);
    expect(result.stepsExecuted[0]!.install.stderr).not.toBe('');
  });

  it('a timeout reported by execa (timedOut true, no exit code) sets timedOut and skips the re-run', async () => {
    const { execa, runInstall, runRite } = await setup();
    execa.mockResolvedValue({ exitCode: undefined, timedOut: true, stdout: '', stderr: '' } as never);

    const result = await runRite(makeReport(), { budget: { maxSteps: 1 } });

    expect(runInstall).not.toHaveBeenCalled();
    expect(result.stepsExecuted[0]!.timedOut).toBe(true);
    expect(result.stepsExecuted[0]!.install.exitCode).not.toBe(0);
  });

  it('a thrown error with timedOut true sets timedOut', async () => {
    const { execa, runRite } = await setup();
    execa.mockRejectedValue(Object.assign(new Error('boom'), { timedOut: true }));

    const result = await runRite(makeReport(), { budget: { maxSteps: 1 } });

    expect(result.stepsExecuted[0]!.timedOut).toBe(true);
  });

  it('a successful upgrade (exit 0) still re-runs install', async () => {
    const { execa, runInstall, runRite } = await setup();
    execa.mockResolvedValue({ exitCode: 0, timedOut: false, stdout: '', stderr: '' } as never);

    await runRite(makeReport(), { budget: { maxSteps: 1 } });

    expect(runInstall).toHaveBeenCalledTimes(1);
  });
});
