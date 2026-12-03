import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findReplacementSteps } from './replace-plan.ts';
import type { AutopsyReport, Executor, StepResult } from '../autopsy/types.ts';

const STACK = [
  "TypeError: sys.error is not a function",
  '    at Object.<anonymous> (/work/node_modules/uglifyjs/lib/process.js:12:5)',
].join('\n');

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'necromancer-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function step(exitCode: number, stderr = ''): StepResult {
  return { command: 'c', exitCode, stdout: '', stderr, durationMs: 1 };
}

function report(over: Partial<AutopsyReport> = {}): AutopsyReport {
  return {
    repoUrl: 'https://github.com/ngrx/store-devtools', clonedAt: 'x', nodeVersion: 'v22', packageManager: 'npm',
    install: step(0), build: step(1, STACK), dependencyIssues: [],
    lastCommit: { sha: 'a', date: 'b' }, repoAgeMonths: 1, status: 'build-failed', sandboxPath: dir, ...over,
  };
}

async function pkg(json: unknown) {
  await writeFile(join(dir, 'package.json'), JSON.stringify(json));
}

function registry(table: Record<string, string>) {
  const calls: string[][] = [];
  const cwds: string[] = [];
  const timeouts: number[] = [];
  const ex: Executor = async (cmd, args, cwd, timeout) => {
    calls.push([cmd, ...args]);
    cwds.push(cwd);
    timeouts.push(timeout);
    const out = table[args.slice(1).join(' ')];
    return out === undefined ? step(1) : { ...step(0), stdout: `${out}\n` };
  };
  return { ex, calls, cwds, timeouts };
}

const REG = {
  'uglifyjs deprecated': 'uglifyjs is deprecated - use uglify-js instead.',
  'uglify-js version': '3.19.3',
};

describe('findReplacementSteps', () => {
  it('builds the uglifyjs replace step for a devDependency, with tiers 1 and 2', async () => {
    await pkg({ devDependencies: { uglifyjs: '^2.4.10' } });
    const { ex, calls, cwds, timeouts } = registry(REG);
    const steps = await findReplacementSteps(report(), new Set(), ex);

    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      kind: 'replace', package: 'uglifyjs', reason: 'deprecated', fromVersion: '^2.4.10', toVersion: '3.19.3',
      replacement: {
        oldPackage: 'uglifyjs', newPackage: 'uglify-js', section: 'devDependencies',
        deprecationMessage: 'uglifyjs is deprecated - use uglify-js instead.',
      },
    });
    expect(steps[0]!.tiers).toEqual([
      { tier: 1, spec: '^2.x', kind: 'range' },
      { tier: 2, spec: '3.19.3', kind: 'exact' },
    ]);
    // read-only metadata calls only, 30 s timeout, not run inside the repo
    expect(calls).toEqual([['npm', 'view', 'uglifyjs', 'deprecated'], ['npm', 'view', 'uglify-js', 'version']]);
    expect(timeouts.every((t) => t === 30_000)).toBe(true);
    expect(cwds.every((c) => c !== dir)).toBe(true);
  });

  it('records the dependencies section', async () => {
    await pkg({ dependencies: { uglifyjs: '^2.4.10' } });
    const steps = await findReplacementSteps(report(), new Set(), registry(REG).ex);
    expect(steps[0]!.replacement!.section).toBe('dependencies');
  });

  it('does nothing when the baseline is green, or no node_modules path is in the output', async () => {
    await pkg({ devDependencies: { uglifyjs: '^2.4.10' } });
    const r = registry(REG);
    expect(await findReplacementSteps(report({ status: 'green', build: step(0) }), new Set(), r.ex)).toEqual([]);
    expect(await findReplacementSteps(report({ build: step(1, 'boom') }), new Set(), r.ex)).toEqual([]);
    expect(r.calls).toEqual([]);
  });

  it('uses the test output when only the test failed', async () => {
    await pkg({ devDependencies: { uglifyjs: '^2.4.10' } });
    const steps = await findReplacementSteps(report({ build: step(0), test: step(1, STACK), status: 'test-failed' }), new Set(), registry(REG).ex);
    expect(steps).toHaveLength(1);
  });

  it('ignores culprits that are not direct dependencies, and locked packages', async () => {
    await pkg({ devDependencies: { other: '^1.0.0' } });
    const r = registry(REG);
    expect(await findReplacementSteps(report(), new Set(), r.ex)).toEqual([]);
    expect(r.calls).toEqual([]);
    await pkg({ devDependencies: { uglifyjs: '^2.4.10' } });
    expect(await findReplacementSteps(report(), new Set(['uglifyjs']), r.ex)).toEqual([]);
    expect(await findReplacementSteps(report(), new Set(['uglify-js']), registry(REG).ex)).toEqual([]);
  });

  it('skips when the registry gives no usable replacement (injection, same name, no message, failure)', async () => {
    await pkg({ devDependencies: { uglifyjs: '^2.4.10' } });
    for (const msg of ['use foo; rm -rf / instead', 'use uglifyjs instead', '', 'use https://x.y/z instead']) {
      expect(await findReplacementSteps(report(), new Set(), registry({ 'uglifyjs deprecated': msg }).ex)).toEqual([]);
    }
    expect(await findReplacementSteps(report(), new Set(), registry({}).ex)).toEqual([]);
  });

  it('keeps tier 1 only when the replacement latest is unknown or invalid', async () => {
    await pkg({ devDependencies: { uglifyjs: '^2.4.10' } });
    const steps = await findReplacementSteps(report(), new Set(), registry({ ...REG, 'uglify-js version': 'not a version; rm' }).ex);
    expect(steps[0]!.tiers).toEqual([{ tier: 1, spec: '^2.x', kind: 'range' }]);
    expect(steps[0]!.toVersion).toBe('unknown');
  });

  it('never throws: executor throws, bad package.json, missing package.json', async () => {
    const boom: Executor = async () => { throw new Error('boom'); };
    await pkg({ devDependencies: { uglifyjs: '^2.4.10' } });
    expect(await findReplacementSteps(report(), new Set(), boom)).toEqual([]);
    await writeFile(join(dir, 'package.json'), '{not json');
    expect(await findReplacementSteps(report(), new Set(), registry(REG).ex)).toEqual([]);
    await rm(join(dir, 'package.json'));
    expect(await findReplacementSteps(report(), new Set(), registry(REG).ex)).toEqual([]);
  });

  it('never calls the executor with an unvalidated name', async () => {
    await pkg({ devDependencies: { uglifyjs: '^2.4.10' } });
    const spy = vi.fn(registry({ 'uglifyjs deprecated': 'use foo$(x) instead' }).ex);
    await findReplacementSteps(report(), new Set(), spy);
    for (const [, args] of spy.mock.calls) expect(args[1]).toMatch(/^[a-z0-9@/._-]+$/);
  });
});
