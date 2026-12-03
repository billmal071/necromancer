/**
 * src/cli.test.ts
 *
 * Tests for the CLI core (src/cli-core.ts): argument parsing, --sandbox being off by
 * default, and failing closed when --sandbox is set but Docker is unavailable.
 * Everything with side effects is injected as a fake; no Docker, git, npm or disk.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  parseArgs,
  runCli,
  DEFAULT_SANDBOX_IMAGE,
  DOCKER_MISSING_MESSAGE,
  type CliDeps,
} from './cli-core.ts';

const URL = 'https://github.com/owner/repo';
const argv = (...args: string[]) => ['node', 'necromancer', ...args];

function sink() {
  const chunks: string[] = [];
  return { write: (t: string) => { chunks.push(t); return true; }, text: () => chunks.join('') };
}

function makeDeps(overrides: Partial<CliDeps> & { dockerAvailable?: boolean; verdict?: string } = {}) {
  const stdout = sink();
  const stderr = sink();
  const fakeExecutor = vi.fn();
  const deps = {
    checkDocker: vi.fn(async () => overrides.dockerAvailable ?? true),
    makeExecutor: vi.fn((_image: string) => fakeExecutor as never),
    runAutopsy: vi.fn(async () => ({ status: 'build-failed', sandboxPath: '/tmp/necromancer-abc' }) as never),
    runRite: vi.fn(async () => ({ status: 'green', stepsExecuted: [] }) as never),
    writeReport: vi.fn(async () => ({ verdict: overrides.verdict ?? 'resurrected', reportPath: '/out/report.md' }) as never),
    mkdir: vi.fn(async () => undefined),
    cleanup: vi.fn(async () => undefined),
    stdout,
    stderr,
  };
  return { deps: deps as unknown as CliDeps, mocks: deps, stdout, stderr, fakeExecutor };
}

describe('parseArgs', () => {
  it('--sandbox is off by default and the image is the default image', () => {
    const parsed = parseArgs(argv(URL), sink());
    expect(parsed).toEqual({ url: URL, budget: 10, sandbox: false, sandboxImage: DEFAULT_SANDBOX_IMAGE, keepSandbox: false });
    expect(DEFAULT_SANDBOX_IMAGE).toBe('node:22-slim');
  });

  it('--sandbox turns sandboxing on and keeps the default image', () => {
    const parsed = parseArgs(argv(URL, '--sandbox'), sink());
    expect(parsed?.sandbox).toBe(true);
    expect(parsed?.sandboxImage).toBe(DEFAULT_SANDBOX_IMAGE);
  });

  it('--sandbox-image sets the image and does not by itself turn sandboxing on', () => {
    const parsed = parseArgs(argv(URL, '--sandbox-image', 'node:20-alpine'), sink());
    expect(parsed?.sandboxImage).toBe('node:20-alpine');
    expect(parsed?.sandbox).toBe(false);
  });

  it('--sandbox and --sandbox-image work together, in any order', () => {
    const a = parseArgs(argv(URL, '--sandbox', '--sandbox-image', 'node:20-alpine'), sink());
    const b = parseArgs(argv('--sandbox-image', 'node:20-alpine', '--sandbox', URL), sink());
    expect(a).toEqual({ url: URL, budget: 10, sandbox: true, sandboxImage: 'node:20-alpine', keepSandbox: false });
    expect(b).toEqual(a);
  });

  it('--sandbox-image without a value is rejected with a message', () => {
    const err = sink();
    expect(parseArgs(argv(URL, '--sandbox-image'), err)).toBeNull();
    expect(err.text()).toContain('--sandbox-image requires an image argument');
  });

  it('--sandbox-image followed by another flag is rejected', () => {
    const err = sink();
    expect(parseArgs(argv(URL, '--sandbox-image', '--sandbox'), err)).toBeNull();
    expect(err.text()).toContain('--sandbox-image requires an image argument');
  });

  it('parses --budget', () => {
    expect(parseArgs(argv(URL, '--budget', '3'), sink())?.budget).toBe(3);
  });

  it('rejects a non-positive or non-integer --budget', () => {
    for (const bad of ['0', '-1', 'abc', '1.5']) {
      const err = sink();
      expect(parseArgs(argv(URL, '--budget', bad), err)).toBeNull();
      expect(err.text()).toContain('--budget must be a positive integer');
    }
  });

  it('rejects an unknown flag', () => {
    const err = sink();
    expect(parseArgs(argv(URL, '--privileged'), err)).toBeNull();
    expect(err.text()).toContain('unknown flag: --privileged');
  });

  it('returns null with no arguments and with no URL', () => {
    expect(parseArgs(argv(), sink())).toBeNull();
    expect(parseArgs(argv('--sandbox'), sink())).toBeNull();
  });
});

describe('runCli: --sandbox is off by default', () => {
  it('without --sandbox it never checks Docker and passes no executor', async () => {
    const { deps, mocks } = makeDeps();

    const code = await runCli(argv(URL), deps);

    expect(code).toBe(0);
    expect(mocks.checkDocker).not.toHaveBeenCalled();
    expect(mocks.makeExecutor).not.toHaveBeenCalled();
    expect(mocks.runAutopsy).toHaveBeenCalledTimes(1);
    expect((mocks.runAutopsy.mock.calls[0] as unknown[])[1]).toEqual({ executor: undefined });
    expect((mocks.runRite.mock.calls[0] as unknown[])[1]).toMatchObject({ executor: undefined, budget: { maxSteps: 10 } });
  });

  it('--sandbox-image alone does not enable the sandbox', async () => {
    const { deps, mocks } = makeDeps();

    await runCli(argv(URL, '--sandbox-image', 'node:20-alpine'), deps);

    expect(mocks.checkDocker).not.toHaveBeenCalled();
    expect(mocks.makeExecutor).not.toHaveBeenCalled();
  });
});

describe('runCli: --sandbox with Docker available', () => {
  it('checks Docker, builds the executor for the chosen image and passes it to autopsy and rite', async () => {
    const { deps, mocks, fakeExecutor } = makeDeps({ dockerAvailable: true });

    const code = await runCli(argv(URL, '--sandbox', '--sandbox-image', 'node:20-alpine'), deps);

    expect(code).toBe(0);
    expect(mocks.checkDocker).toHaveBeenCalledTimes(1);
    expect(mocks.makeExecutor).toHaveBeenCalledWith('node:20-alpine');
    expect((mocks.runAutopsy.mock.calls[0] as unknown[])[1]).toEqual({ executor: fakeExecutor });
    expect((mocks.runRite.mock.calls[0] as unknown[])[1]).toMatchObject({ executor: fakeExecutor });
  });

  it('uses the default image when none is given', async () => {
    const { deps, mocks } = makeDeps({ dockerAvailable: true });

    await runCli(argv(URL, '--sandbox'), deps);

    expect(mocks.makeExecutor).toHaveBeenCalledWith('node:22-slim');
  });
});

describe('runCli: --sandbox without Docker fails closed', () => {
  it('exits 1 with the clear message and runs nothing', async () => {
    const { deps, mocks, stderr, stdout } = makeDeps({ dockerAvailable: false });

    const code = await runCli(argv(URL, '--sandbox'), deps);

    expect(code).toBe(1);
    expect(stderr.text()).toBe(DOCKER_MISSING_MESSAGE);
    expect(stderr.text()).toContain('--sandbox requires Docker');
    expect(stderr.text()).toContain('Docker is not available on this host');
    // Nothing ran: no clone/autopsy, no rite, no report, no executor, no output dir.
    expect(mocks.runAutopsy).not.toHaveBeenCalled();
    expect(mocks.runRite).not.toHaveBeenCalled();
    expect(mocks.writeReport).not.toHaveBeenCalled();
    expect(mocks.makeExecutor).not.toHaveBeenCalled();
    expect(mocks.mkdir).not.toHaveBeenCalled();
    expect(stdout.text()).toBe('');
  });

  it('never falls back to the host: no executor-less autopsy is started', async () => {
    const { deps, mocks } = makeDeps({ dockerAvailable: false });

    await runCli(argv(URL, '--sandbox', '--sandbox-image', 'node:20-alpine'), deps);

    expect(mocks.runAutopsy).not.toHaveBeenCalled();
  });
});

describe('runCli: other exit codes', () => {
  it('exits 1 on an invalid URL without checking Docker', async () => {
    const { deps, mocks, stderr } = makeDeps();

    const code = await runCli(argv('http://evil.example.com/x/y', '--sandbox'), deps);

    expect(code).toBe(1);
    expect(stderr.text()).toContain('not a valid public GitHub HTTPS URL');
    expect(mocks.checkDocker).not.toHaveBeenCalled();
    expect(mocks.runAutopsy).not.toHaveBeenCalled();
  });

  it('exits 1 and prints usage on bad arguments', async () => {
    const { deps, stderr } = makeDeps();

    const code = await runCli(argv(), deps);

    expect(code).toBe(1);
    expect(stderr.text()).toContain('Usage: necromancer');
  });

  it('exits 0 for resurrected and healthy, 1 for partial and still-dead', async () => {
    const expected: Record<string, number> = { resurrected: 0, healthy: 0, partial: 1, 'still-dead': 1 };
    for (const [verdict, want] of Object.entries(expected)) {
      const { deps } = makeDeps({ verdict });
      expect(await runCli(argv(URL), deps)).toBe(want);
    }
  });

  it('exits 1 when the autopsy throws', async () => {
    const { deps, mocks, stderr } = makeDeps();
    mocks.runAutopsy.mockRejectedValueOnce(new Error('boom'));

    const code = await runCli(argv(URL), deps);

    expect(code).toBe(1);
    expect(stderr.text()).toContain('Error during autopsy');
  });
});

describe('sandbox clone cleanup', () => {
  it('deletes the clone after a normal run', async () => {
    const { deps, mocks } = makeDeps();
    await runCli(argv(URL), deps);
    expect(mocks.cleanup).toHaveBeenCalledWith('/tmp/necromancer-abc');
  });

  it('deletes the clone even when the rite throws', async () => {
    const { deps, mocks } = makeDeps();
    mocks.runRite.mockRejectedValueOnce(new Error('boom'));
    expect(await runCli(argv(URL), deps)).toBe(1);
    expect(mocks.cleanup).toHaveBeenCalledTimes(1);
  });

  it('--keep-sandbox keeps it', async () => {
    const { deps, mocks } = makeDeps();
    await runCli(argv(URL, '--keep-sandbox'), deps);
    expect(mocks.cleanup).not.toHaveBeenCalled();
  });

  it('removeSandboxDir only deletes necromancer-* directories directly inside the temp dir', async () => {
    const { mkdtemp, mkdir, access, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { removeSandboxDir } = await import('./cli-core.js');
    const ok = await mkdtemp(join(tmpdir(), 'necromancer-'));
    await removeSandboxDir(ok);
    await expect(access(ok)).rejects.toThrow();
    const other = await mkdtemp(join(tmpdir(), 'keepme-'));
    await removeSandboxDir(other);
    await expect(access(other)).resolves.toBeUndefined();
    const nested = join(other, 'necromancer-x');
    await mkdir(nested);
    await removeSandboxDir(nested);
    await expect(access(nested)).resolves.toBeUndefined();
    await rm(other, { recursive: true, force: true });
  });
});
