/**
 * 'replace' step behaviour of runRite. Same fakes as runner.tiers.test.ts: fs is an in-memory
 * store, install/build/test and detectStack are mocked, nothing touches the host.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AutopsyReport, Executor, StepResult } from '../autopsy/types.ts';

const SB = '/sb';
const PKGJSON = `${SB}/package.json`;
const LOCK = `${SB}/package-lock.json`;
const NEW_PKG_JSON = `${SB}/node_modules/uglify-js/package.json`;
const ORIGINAL = JSON.stringify({ devDependencies: { uglifyjs: '^2.4.10' } });

const store = vi.hoisted(() => new Map<string, string>());

vi.mock('execa');
vi.mock('../autopsy/install.js');
vi.mock('../autopsy/build.js');
vi.mock('../autopsy/test-runner.js');
vi.mock('../autopsy/detect-stack.js');
vi.mock('node:fs/promises', () => ({
  readFile: async (path: string, enc?: string) => {
    const v = store.get(path);
    if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return enc !== undefined ? v : Buffer.from(v);
  },
  writeFile: async (path: string, data: string | Buffer) => {
    store.set(path, data.toString());
  },
  rm: async (path: string) => {
    store.delete(path);
  },
}));

type Exit = { install: number; build: number; test: number };

function res(exitCode: number, stdout = '', stderr = ''): StepResult {
  return { command: 'cmd', exitCode, stdout, stderr: exitCode === 0 ? stderr : stderr || 'fail', durationMs: 1 };
}

const STACK = 'TypeError: sys.error is not a function\n  at /work/node_modules/uglifyjs/lib/process.js:1:1';

function makeReport(over: Partial<AutopsyReport> = {}): AutopsyReport {
  return {
    repoUrl: 'https://github.com/ngrx/store-devtools', clonedAt: 'x', nodeVersion: 'v22', packageManager: 'npm',
    install: res(0), build: res(1, '', STACK), dependencyIssues: [],
    lastCommit: { sha: 'a', date: 'b' }, repoAgeMonths: 1, status: 'build-failed', sandboxPath: SB, ...over,
  };
}

const meta: Executor = async (_c, args) => {
  const key = args.slice(1).join(' ');
  if (key === 'uglifyjs deprecated') return res(0, 'uglifyjs is deprecated - use uglify-js instead.\n');
  if (key === 'uglify-js version') return res(0, '3.19.3\n');
  return res(1);
};

/** Fake apply executor. Records argv; mutates the in-memory package.json and node_modules. */
function applyExecutor(opts: { failUninstall?: boolean } = {}) {
  const calls: string[][] = [];
  const ex: Executor = async (_cmd, args) => {
    calls.push(args);
    if (args[0] === 'install') {
      const spec = args[1]!.split('@').pop()!;
      store.set(PKGJSON, `AFTER-INSTALL:${spec}`);
      store.set(LOCK, `LOCK:${spec}`);
      store.set(NEW_PKG_JSON, JSON.stringify({ version: spec.startsWith('^2') ? '2.8.29' : '3.19.3' }));
      return res(0);
    }
    store.set(PKGJSON, 'HALF-UNINSTALLED');
    return opts.failUninstall ? res(1, '', 'npm ERR! uninstall failed') : res(0);
  };
  return { ex, calls };
}

async function setup(script: Exit[]) {
  const { detectStack } = await import('../autopsy/detect-stack.js');
  const { runInstall } = await import('../autopsy/install.js');
  const { runBuild } = await import('../autopsy/build.js');
  const { runTests } = await import('../autopsy/test-runner.js');
  let run = -1;
  vi.mocked(detectStack).mockResolvedValue({ hasPackageJson: true, packageManager: 'npm', buildScript: 'build', testScript: 'test' });
  vi.mocked(runInstall).mockImplementation(async () => { run++; return res(script[run]?.install ?? 1); });
  vi.mocked(runBuild).mockImplementation(async () => res(script[run]?.build ?? 1));
  vi.mocked(runTests).mockImplementation(async () => res(script[run]?.test ?? 1));
  const { runRite } = await import('./runner.ts');
  return { runRite };
}

beforeEach(() => {
  vi.resetAllMocks();
  store.clear();
  store.set(PKGJSON, ORIGINAL);
  store.set(LOCK, 'ORIGINAL-LOCK');
});

describe('replace step execution', () => {
  it('tier 1: installs the replacement at the old major with --save-dev, then uninstalls the old package', async () => {
    const { runRite } = await setup([{ install: 0, build: 0, test: 0 }]);
    const { ex, calls } = applyExecutor();
    const r = await runRite(makeReport(), { executor: ex, metadataExecutor: meta });

    expect(calls).toEqual([
      ['install', 'uglify-js@^2.x', '--save-dev', '--legacy-peer-deps', '--ignore-scripts'],
      ['uninstall', 'uglifyjs', '--legacy-peer-deps', '--ignore-scripts'],
    ]);
    expect(r.status).toBe('green');
    expect(r.stepsPlanned[0]).toMatchObject({ kind: 'replace', package: 'uglifyjs' });
    expect(r.stepsExecuted).toHaveLength(1);
    expect(r.stepsExecuted[0]!.attempt).toMatchObject({
      tier: 1, requested: '^2.x', result: 'improved', installedVersion: '2.8.29', reverted: false,
    });
  });

  it('uses --save when the old package lived in dependencies', async () => {
    store.set(PKGJSON, JSON.stringify({ dependencies: { uglifyjs: '^2.4.10' } }));
    const { runRite } = await setup([{ install: 0, build: 0, test: 0 }]);
    const { ex, calls } = applyExecutor();
    await runRite(makeReport(), { executor: ex, metadataExecutor: meta });
    expect(calls[0]).toEqual(['install', 'uglify-js@^2.x', '--save', '--legacy-peer-deps', '--ignore-scripts']);
  });

  it('tier 2 (replacement latest) runs only when tier 1 does not improve', async () => {
    const { runRite } = await setup([
      { install: 0, build: 1, test: 1 }, // tier 1 vs baseline install green: no change
      { install: 0, build: 0, test: 0 }, // tier 2 green
    ]);
    const { ex, calls } = applyExecutor();
    const r = await runRite(makeReport(), { executor: ex, metadataExecutor: meta });

    expect(calls.filter((a) => a[0] === 'install').map((a) => a[1])).toEqual(['uglify-js@^2.x', 'uglify-js@3.19.3']);
    expect(r.stepsExecuted.map((o) => o.attempt!.tier)).toEqual([1, 2]);
    expect(r.stepsExecuted[1]!.attempt).toMatchObject({ result: 'improved', installedVersion: '3.19.3' });
  });

  it('restores package.json and lockfile when tier 1 regresses, and starts tier 2 from the original files', async () => {
    const { runRite } = await setup([
      { install: 1, build: 1, test: 1 }, // regresses: install was green
      { install: 0, build: 0, test: 0 },
    ]);
    const { ex } = applyExecutor();
    const r = await runRite(makeReport(), { executor: ex, metadataExecutor: meta });
    expect(r.stepsExecuted[0]!.attempt).toMatchObject({ result: 'regressed', reverted: true });
    expect(r.stepsExecuted[0]!.attempt!.installedVersion).toBeUndefined();
    expect(r.stepsExecuted[1]!.attempt!.tier).toBe(2);
  });

  it('restores everything after a regression when the budget ends there', async () => {
    const { runRite } = await setup([{ install: 1, build: 1, test: 1 }]);
    const { ex } = applyExecutor();
    const r = await runRite(makeReport(), { executor: ex, metadataExecutor: meta, budget: { maxSteps: 1 } });
    expect(r.stepsExecuted[0]!.attempt).toMatchObject({ result: 'regressed', reverted: true });
    expect(store.get(PKGJSON)).toBe(ORIGINAL);
    expect(store.get(LOCK)).toBe('ORIGINAL-LOCK');
  });

  it('a failed uninstall restores the snapshot and skips verification', async () => {
    const { runRite } = await setup([]);
    const { runInstall } = await import('../autopsy/install.js');
    const { ex } = applyExecutor({ failUninstall: true });
    const r = await runRite(makeReport(), { executor: ex, metadataExecutor: meta, budget: { maxSteps: 1 } });
    expect(r.stepsExecuted[0]!.attempt).toMatchObject({ result: 'apply-failed', reverted: true });
    expect(runInstall).not.toHaveBeenCalled();
    expect(store.get(PKGJSON)).toBe(ORIGINAL);
    expect(store.get(LOCK)).toBe('ORIGINAL-LOCK');
  });

  it('counts each tier attempt against the budget', async () => {
    const { runRite } = await setup([{ install: 0, build: 1, test: 1 }, { install: 0, build: 1, test: 1 }]);
    const { ex, calls } = applyExecutor();
    const r = await runRite(makeReport(), { executor: ex, metadataExecutor: meta, budget: { maxSteps: 1 } });
    expect(r.stepsExecuted).toHaveLength(1);
    expect(calls.filter((a) => a[0] === 'install')).toHaveLength(1);
  });

  it('runs the replace step before version bumps', async () => {
    const { runRite } = await setup([{ install: 1, build: 1, test: 1 }]);
    const { ex, calls } = applyExecutor();
    await runRite(
      makeReport({ dependencyIssues: [{ name: 'pkg-a', pinned: '1.0.0', latest: '2.0.0', deprecated: false }] }),
      { executor: ex, metadataExecutor: meta, budget: { maxSteps: 1 } },
    );
    expect(calls[0]![1]).toBe('uglify-js@^2.x');
  });

  it('every npm call keeps --ignore-scripts', async () => {
    const { runRite } = await setup([]);
    const { ex, calls } = applyExecutor();
    await runRite(makeReport(), { executor: ex, metadataExecutor: meta });
    for (const a of calls) expect(a).toContain('--ignore-scripts');
  });

  it('plans no replace step when the registry names no replacement', async () => {
    const { runRite } = await setup([]);
    const { ex, calls } = applyExecutor();
    const none: Executor = async () => res(1);
    const r = await runRite(makeReport(), { executor: ex, metadataExecutor: none });
    expect(r.status).toBe('nothing-to-do');
    expect(calls).toEqual([]);
  });

  it('never replaces a locked package', async () => {
    const { runRite } = await setup([]);
    const { ex, calls } = applyExecutor();
    const r = await runRite(makeReport(), { executor: ex, metadataExecutor: meta, lockedPackages: new Set(['uglifyjs']) });
    expect(r.stepsPlanned).toEqual([]);
    expect(calls).toEqual([]);
  });
});
