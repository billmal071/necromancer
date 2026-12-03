import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { planUpgrades } from './planner.ts';
import { planTiers } from './tiers.ts';
import type { AutopsyReport } from '../autopsy/types.ts';
import type { UpgradeStep } from './types.ts';

const fail = { command: 'c', exitCode: 1, stdout: '', stderr: 'x', durationMs: 1 };

function report(issues: AutopsyReport['dependencyIssues']): AutopsyReport {
  return {
    repoUrl: 'https://github.com/o/r', clonedAt: 'x', nodeVersion: 'v22', packageManager: 'npm',
    install: { ...fail, exitCode: 0 }, build: fail, dependencyIssues: issues,
    lastCommit: { sha: 'a', date: 'b' }, repoAgeMonths: 1, status: 'build-failed', sandboxPath: '/sb',
  };
}

function replaceStep(oldName = 'uglifyjs', newName = 'uglify-js'): UpgradeStep {
  return {
    kind: 'replace', package: oldName, fromVersion: '^2.4.10', toVersion: '3.19.3', reason: 'deprecated',
    tiers: planTiers('^2.4.10', '3.19.3'),
    replacement: { oldPackage: oldName, newPackage: newName, section: 'devDependencies', deprecationMessage: 'use x instead' },
  };
}

const budget = (n: number) => ({ maxSteps: n, stepTimeoutMs: 1000 });
const issue = (name: string) => ({ name, pinned: '1.0.0', latest: '2.0.0', deprecated: false });

describe('planUpgrades with replacements', () => {
  it('puts the replace step first, before version bumps', () => {
    const plan = planUpgrades(report([issue('a'), issue('b')]), new Set(), budget(10), [replaceStep()]);
    expect(plan.map((s) => s.package)).toEqual(['uglifyjs', 'a', 'b']);
    expect(plan[0]!.kind).toBe('replace');
  });

  it('a replacement alone makes a non-empty plan', () => {
    expect(planUpgrades(report([]), new Set(), budget(10), [replaceStep()])).toHaveLength(1);
  });

  it('counts against the budget', () => {
    const plan = planUpgrades(report([issue('a'), issue('b')]), new Set(), budget(2), [replaceStep()]);
    expect(plan.map((s) => s.package)).toEqual(['uglifyjs', 'a']);
    expect(planUpgrades(report([issue('a')]), new Set(), budget(0), [replaceStep()])).toEqual([]);
  });

  it('never replaces a locked package or uses a locked replacement', () => {
    expect(planUpgrades(report([]), new Set(['uglifyjs']), budget(5), [replaceStep()])).toEqual([]);
    expect(planUpgrades(report([]), new Set(['uglify-js']), budget(5), [replaceStep()])).toEqual([]);
  });

  it('drops a version bump of the package being replaced', () => {
    const plan = planUpgrades(report([issue('uglifyjs'), issue('a')]), new Set(), budget(5), [replaceStep()]);
    expect(plan.filter((s) => s.package === 'uglifyjs')).toHaveLength(1);
    expect(plan[0]!.kind).toBe('replace');
  });

  it('is unchanged without replacements', () => {
    expect(planUpgrades(report([issue('a')]), new Set(), budget(5)).map((s) => s.package)).toEqual(['a']);
  });

  it('property: length <= budget, no locked package, replacements first', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 6 }),
        fc.subarray(['a', 'b', 'c', 'uglifyjs', 'uglify-js']),
        fc.boolean(),
        (max, locked, withReplace) => {
          const plan = planUpgrades(report([issue('a'), issue('b'), issue('c')]), new Set(locked), budget(max), withReplace ? [replaceStep()] : []);
          expect(plan.length).toBeLessThanOrEqual(max);
          for (const s of plan) expect(locked).not.toContain(s.package);
          const firstUpgrade = plan.findIndex((s) => s.kind !== 'replace');
          if (firstUpgrade >= 0) expect(plan.slice(firstUpgrade).every((s) => s.kind !== 'replace')).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });
});
