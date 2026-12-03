/**
 * Two-tier upgrade behaviour of runRite. All process execution and the
 * filesystem are faked; nothing touches the host.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import type { AutopsyReport, StepResult } from '../autopsy/types.ts';

const SB = '/sb';
const PKGJSON = `${SB}/package.json`;
const LOCK = `${SB}/package-lock.json`;
const YARN = `${SB}/yarn.lock`;

const store = vi.hoisted(() => new Map<string, string>());

vi.mock('execa');
vi.mock('../autopsy/install.js');
vi.mock('../autopsy/build.js');
vi.mock('../autopsy/test-runner.js');
vi.mock('../autopsy/detect-stack.js');
vi.mock('node:fs/promises', () => ({
  // Plain functions (not vi.fn) so vi.resetAllMocks() cannot wipe them.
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

function result(exitCode: number): StepResult {
  return { command: 'cmd', exitCode, stdout: '', stderr: exitCode === 0 ? '' : 'fail', durationMs: 1 };
}

function makeReport(issues: AutopsyReport['dependencyIssues'], overrides?: Partial<AutopsyReport>): AutopsyReport {
  return {
    repoUrl: 'https://github.com/owner/repo',
    clonedAt: '2026-01-01T00:00:00Z',
    nodeVersion: 'v22.0.0',
    packageManager: 'npm',
    install: result(1),
    build: result(1),
    dependencyIssues: issues,
    lastCommit: { sha: 'abc', date: '2024-01-01T00:00:00Z' },
    repoAgeMonths: 12,
    status: 'install-failed',
    sandboxPath: SB,
    ...overrides,
  };
}

/** Wire the mocks. `script[i]` is the exit codes of the i-th verification run. */
async function setup(script: Exit[]) {
  const { execa } = await import('execa');
  const { detectStack } = await import('../autopsy/detect-stack.js');
  const { runInstall } = await import('../autopsy/install.js');
  const { runBuild } = await import('../autopsy/build.js');
  const { runTests } = await import('../autopsy/test-runner.js');

  const specs: string[] = [];
  const pkgJsonBefore: (string | undefined)[] = [];
  let run = -1;

  vi.mocked(detectStack).mockResolvedValue({
    hasPackageJson: true, packageManager: 'npm', buildScript: 'build', testScript: 'test',
  });
  vi.mocked(execa).mockImplementation((async (_cmd: string, args: string[]) => {
    const spec = args[1] as string;
    specs.push(spec);
    pkgJsonBefore.push(store.get(PKGJSON));
    store.set(PKGJSON, `CHANGED:${spec}`);
    store.set(LOCK, `LOCK:${spec}`);
    store.set(YARN, `YARN:${spec}`); // created by the attempt, did not exist before
    return { exitCode: 0, stdout: '', stderr: '' };
  }) as never);
  vi.mocked(runInstall).mockImplementation(async () => {
    run++;
    return result(script[run]?.install ?? 1);
  });
  vi.mocked(runBuild).mockImplementation(async () => result(script[run]?.build ?? 1));
  vi.mocked(runTests).mockImplementation(async () => result(script[run]?.test ?? 1));

  const { runRite } = await import('./runner.ts');
  return { execa: vi.mocked(execa), runInstall: vi.mocked(runInstall), runRite, specs, pkgJsonBefore };
}

const ISSUE = { name: 'pkg-a', pinned: '1.0.0', latest: '2.0.0', deprecated: false };

beforeEach(() => {
  vi.resetAllMocks();
  store.clear();
  store.set(PKGJSON, 'ORIGINAL');
  store.set(LOCK, 'ORIGINAL-LOCK');
});

describe('tier order', () => {
  it('tries tier 1 (range) first, then tier 2 (exact latest) when tier 1 does not improve', async () => {
    const { runRite, specs } = await setup([
      { install: 1, build: 1, test: 1 }, // tier 1: no change
      { install: 0, build: 0, test: 0 }, // tier 2: green
    ]);
    const result = await runRite(makeReport([ISSUE]));

    expect(specs).toEqual(['pkg-a@^1.x', 'pkg-a@2.0.0']);
    expect(result.status).toBe('green');
    expect(result.stepsExecuted.map((o) => o.attempt?.tier)).toEqual([1, 2]);
    expect(result.stepsExecuted[0]!.attempt).toMatchObject({ requested: '^1.x', kind: 'range', result: 'no-change' });
    expect(result.stepsExecuted[1]!.attempt).toMatchObject({ requested: '2.0.0', kind: 'exact', result: 'improved' });
  });

  it('skips tier 2 when tier 1 turns the build fully green', async () => {
    const { runRite, specs } = await setup([{ install: 0, build: 0, test: 0 }]);
    const result = await runRite(makeReport([ISSUE]));
    expect(specs).toEqual(['pkg-a@^1.x']);
    expect(result.status).toBe('green');
    expect(result.stepsExecuted).toHaveLength(1);
  });

  it('skips tier 2 when tier 1 strictly increases the number of green phases', async () => {
    const { runRite, specs } = await setup([{ install: 0, build: 1, test: 1 }]);
    const result = await runRite(makeReport([ISSUE]));
    expect(specs).toEqual(['pkg-a@^1.x']);
    expect(result.status).toBe('budget-exhausted');
    expect(result.finalBuildStatus).toBe('build-failed');
    expect(result.stepsExecuted[0]!.attempt!.result).toBe('improved');
  });

  it('uses only tier 1 when latest is inside the current major', async () => {
    const { runRite, specs } = await setup([{ install: 1, build: 1, test: 1 }]);
    await runRite(makeReport([{ ...ISSUE, pinned: '4.0.0', latest: '4.17.21' }]));
    expect(specs).toEqual(['pkg-a@^4.x']);
  });

  it('uses ~0.minor.x for a 0.x package', async () => {
    const { runRite, specs } = await setup([{ install: 1, build: 1, test: 1 }, { install: 1, build: 1, test: 1 }]);
    await runRite(makeReport([{ ...ISSUE, pinned: '0.8.1', latest: '1.2.0' }]));
    expect(specs).toEqual(['pkg-a@~0.8.x', 'pkg-a@1.2.0']);
  });
});

describe('budget counts attempts', () => {
  it('maxSteps 1 allows only tier 1 even though tier 2 exists', async () => {
    const { runRite, specs } = await setup([{ install: 1, build: 1, test: 1 }]);
    const result = await runRite(makeReport([ISSUE]), { budget: { maxSteps: 1 } });
    expect(specs).toEqual(['pkg-a@^1.x']);
    expect(result.stepsExecuted).toHaveLength(1);
    expect(result.status).toBe('budget-exhausted');
  });

  it('maxSteps 3 over two packages stops after three attempts', async () => {
    const { runRite, specs } = await setup([]);
    const result = await runRite(
      makeReport([ISSUE, { ...ISSUE, name: 'pkg-b' }]),
      { budget: { maxSteps: 3 } },
    );
    expect(specs).toHaveLength(3);
    expect(result.stepsExecuted).toHaveLength(3);
  });
});

describe('restore on regression', () => {
  it('restores package.json and lockfiles, and removes files the attempt created', async () => {
    // Baseline: install green, build red. Attempt makes install red -> regression.
    const { runRite } = await setup([{ install: 1, build: 0, test: 0 }]);
    const result = await runRite(
      makeReport([{ ...ISSUE, pinned: '4.0.0', latest: '4.17.21' }], { install: result0(), status: 'build-failed' }),
    );

    expect(result.stepsExecuted[0]!.attempt).toMatchObject({ result: 'regressed', reverted: true });
    expect(result.stepsExecuted[0]!.attempt!.installedVersion).toBeUndefined();
    expect(store.get(PKGJSON)).toBe('ORIGINAL');
    expect(store.get(LOCK)).toBe('ORIGINAL-LOCK');
    expect(store.has(YARN)).toBe(false);
    expect(result.finalBuildStatus).toBe('build-failed'); // the baseline state, not the regressed one
  });

  it('the next tier starts from the restored files', async () => {
    const { runRite, pkgJsonBefore } = await setup([
      { install: 1, build: 1, test: 1 }, // tier 1 regresses vs baseline (install was green)
      { install: 0, build: 0, test: 0 }, // tier 2 green
    ]);
    await runRite(makeReport([ISSUE], { install: result0() }));
    expect(pkgJsonBefore).toEqual(['ORIGINAL', 'ORIGINAL']);
    expect(store.get(PKGJSON)).toBe('CHANGED:pkg-a@2.0.0');
  });

  it('an attempt that raises the green count without a regression is kept, not reverted', async () => {
    const { runRite } = await setup([{ install: 0, build: 0, test: 1 }]);
    // baseline install green, build red, test red; attempt: install+build green, test red -> improved (not regressed)
    const improved = await runRite(
      makeReport([{ ...ISSUE, pinned: '4.0.0', latest: '4.1.0' }], { install: result0() }),
    );
    expect(improved.stepsExecuted[0]!.attempt!.reverted).toBe(false);
  });

  it('restores after a failed npm install and records apply-failed', async () => {
    const { execa, runRite, runInstall } = await setup([]);
    execa.mockImplementation((async () => {
      store.set(PKGJSON, 'HALF-WRITTEN');
      return { exitCode: 1, stdout: '', stderr: 'npm ERR! ETARGET' };
    }) as never);
    const result = await runRite(makeReport([{ ...ISSUE, pinned: '4.0.0', latest: '4.1.0' }]));
    expect(runInstall).not.toHaveBeenCalled();
    expect(result.stepsExecuted[0]!.attempt).toMatchObject({ result: 'apply-failed', reverted: true });
    expect(store.get(PKGJSON)).toBe('ORIGINAL');
  });
});

describe('no-op detection', () => {
  it('skips the verification run when the installed version did not change, then tries tier 2', async () => {
    store.set(`${SB}/node_modules/pkg-a/package.json`, JSON.stringify({ version: '1.0.0' }));
    const { execa, runRite, runInstall, specs } = await setup([{ install: 0, build: 0, test: 0 }]);
    const base = execa.getMockImplementation()!;
    execa.mockImplementation((async (cmd: string, args: string[]) => {
      const r = await (base as (...a: unknown[]) => Promise<unknown>)(cmd, args);
      if (args[1] === 'pkg-a@2.0.0') {
        store.set(`${SB}/node_modules/pkg-a/package.json`, JSON.stringify({ version: '2.0.0' }));
      }
      return r;
    }) as never);

    const result = await runRite(makeReport([ISSUE]));

    expect(specs).toEqual(['pkg-a@^1.x', 'pkg-a@2.0.0']);
    expect(runInstall).toHaveBeenCalledTimes(1); // only the tier-2 verification
    expect(result.stepsExecuted[0]!.attempt).toMatchObject({ result: 'no-op', reverted: true });
    expect(result.stepsExecuted[1]!.attempt).toMatchObject({ result: 'improved', installedVersion: '2.0.0' });
  });
});

describe('safety flags are unchanged', () => {
  it('every upgrade call keeps --ignore-scripts and a validated spec', async () => {
    const { execa, runRite } = await setup([]);
    await runRite(makeReport([ISSUE, { ...ISSUE, name: 'pkg-b', pinned: '0.3.0', latest: '0.4.0' }]));
    for (const [, args] of execa.mock.calls) {
      expect(args).toContain('--ignore-scripts');
      expect((args as string[])[1]).toMatch(/^pkg-[ab]@(\^[1-9]\d*\.x|~0\.\d+\.x|\d+\.\d+\.\d+)$/);
    }
  });

  it('routes every upgrade through the executor when one is given', async () => {
    const { execa, runRite } = await setup([{ install: 1, build: 1, test: 1 }, { install: 1, build: 1, test: 1 }]);
    const calls: string[][] = [];
    const executor = vi.fn(async (_c: string, args: string[]) => {
      calls.push(args);
      return result(0);
    });
    await runRite(makeReport([ISSUE]), { executor });
    expect(execa).not.toHaveBeenCalled();
    expect(calls.filter((a) => a[0] === 'install' && a[1]!.startsWith('pkg-a@'))).toHaveLength(2);
    for (const a of calls) expect(a).toContain('--ignore-scripts');
  });
});

describe('properties', () => {
  const exitArb = fc.record({
    install: fc.constantFrom(0, 1),
    build: fc.constantFrom(0, 1),
    test: fc.constantFrom(0, 1),
  });
  const issueArb = fc.record({
    name: fc.constantFrom('pkg-a', 'pkg-b', 'pkg-c'),
    pinned: fc.constantFrom('1.0.0', '3.2.1', '0.8.1', '4.0.0'),
    latest: fc.constantFrom('2.0.0', '4.17.21', '0.9.0', '4.9.9'),
    deprecated: fc.constant(false),
  });

  it('never exceeds the budget, keeps tier order per package, and ends on restored files after a regression', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(exitArb, { maxLength: 12 }),
        fc.array(issueArb, { minLength: 1, maxLength: 3 }).map((xs) => xs.filter((x, i) => xs.findIndex((y) => y.name === x.name) === i)),
        fc.integer({ min: 0, max: 7 }),
        fc.boolean(),
        async (script, issues, maxSteps, baselineInstallGreen) => {
          vi.resetAllMocks();
          store.clear();
          store.set(PKGJSON, 'ORIGINAL');
          store.set(LOCK, 'ORIGINAL-LOCK');
          const { runRite, pkgJsonBefore } = await setup(script);
          const report = makeReport(issues, baselineInstallGreen ? { install: result0() } : undefined);

          const res = await runRite(report, { budget: { maxSteps } });

          expect(res.stepsExecuted.length).toBeLessThanOrEqual(maxSteps);

          const lastTierByPkg = new Map<string, number>();
          for (const o of res.stepsExecuted) {
            const prev = lastTierByPkg.get(o.step.package) ?? 0;
            expect(o.attempt!.tier).toBeGreaterThan(prev);
            lastTierByPkg.set(o.step.package, o.attempt!.tier);
          }

          const last = res.stepsExecuted[res.stepsExecuted.length - 1];
          if (last?.attempt?.result === 'regressed') {
            expect(last.attempt.reverted).toBe(true);
            expect(store.get(PKGJSON)).toBe(pkgJsonBefore[res.stepsExecuted.length - 1]);
          }
          for (const o of res.stepsExecuted) {
            if (o.attempt!.result === 'regressed') expect(o.attempt!.installedVersion).toBeUndefined();
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

function result0(): StepResult {
  return result(0);
}
