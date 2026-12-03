import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { planUpgrades } from './planner.ts';
import { planTiers, tier1Range, VALID_RANGE, VALID_SEMVER, isValidSpec, classify } from './tiers.ts';
import type { AutopsyReport, DependencyIssue } from '../autopsy/types.ts';

const semverArb = fc
  .tuple(fc.nat({ max: 40 }), fc.nat({ max: 40 }), fc.nat({ max: 40 }))
  .map(([a, b, c]) => `${a}.${b}.${c}`);

/** Pinned strings as they appear in package.json: plain, caret, tilde or v-prefixed. */
const pinnedArb = fc
  .tuple(fc.constantFrom('', '^', '~', 'v', '>='), semverArb)
  .map(([prefix, v]) => `${prefix}${v}`);

const majorOf = (v: string): number => Number(/(\d+)\./.exec(v)![1]);

function report(issues: DependencyIssue[]): AutopsyReport {
  return {
    repoUrl: 'https://github.com/o/r',
    clonedAt: '2026-01-01T00:00:00Z',
    nodeVersion: 'v22',
    packageManager: 'npm',
    install: { command: 'i', exitCode: 1, stdout: '', stderr: '', durationMs: 1 },
    build: { command: 'b', exitCode: 1, stdout: '', stderr: '', durationMs: 1 },
    dependencyIssues: issues,
    lastCommit: { sha: 'abc', date: '2024-01-01T00:00:00Z' },
    repoAgeMonths: 1,
    status: 'build-failed',
    sandboxPath: '/tmp/x',
  };
}

describe('tier properties', () => {
  it('a tier-1 range never changes the major of the pinned version', () => {
    fc.assert(
      fc.property(pinnedArb, (pinned) => {
        const range = tier1Range(pinned);
        expect(range).toBeDefined();
        const major = majorOf(pinned);
        if (major === 0) {
          expect(range!.startsWith('~0.')).toBe(true);
        } else {
          expect(range).toBe(`^${major}.x`);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('tier-1 ranges always pass strict validation', () => {
    fc.assert(
      fc.property(pinnedArb, (pinned) => {
        const range = tier1Range(pinned)!;
        expect(VALID_RANGE.test(range)).toBe(true);
        expect(isValidSpec(range)).toBe(true);
      }),
      { numRuns: 1000 },
    );
  });

  it('arbitrary strings that are not ^N.x or ~0.M.x never pass VALID_RANGE', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        if (VALID_RANGE.test(s)) {
          expect(/^(\^[1-9]\d{0,8}\.x|~0\.\d{1,9}\.x)$/.test(s)).toBe(true);
        }
      }),
      { numRuns: 2000 },
    );
  });

  it('tier order is always tier 1 before tier 2, with at most one of each', () => {
    fc.assert(
      fc.property(pinnedArb, semverArb, (pinned, latest) => {
        const tiers = planTiers(pinned, latest);
        const nums = tiers.map((t) => t.tier);
        expect(nums).toEqual([...nums].sort());
        expect(new Set(nums).size).toBe(nums.length);
        expect(nums.length).toBeLessThanOrEqual(2);
        for (const t of tiers) {
          expect(t.kind).toBe(t.tier === 1 ? 'range' : 'exact');
          expect(isValidSpec(t.spec)).toBe(true);
          if (t.tier === 2) expect(VALID_SEMVER.test(t.spec)).toBe(true);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('tier 2 is the exact latest and is only present when latest leaves the tier-1 range', () => {
    fc.assert(
      fc.property(pinnedArb, semverArb, (pinned, latest) => {
        const tiers = planTiers(pinned, latest);
        const t2 = tiers.find((t) => t.tier === 2);
        if (t2 !== undefined) expect(t2.spec).toBe(latest);
        const sameMajor = majorOf(pinned) === majorOf(latest) && majorOf(pinned) > 0;
        if (sameMajor) expect(t2).toBeUndefined();
      }),
      { numRuns: 1000 },
    );
  });

  it('planner stays deterministic and every step carries ordered tiers', () => {
    const issueArb: fc.Arbitrary<DependencyIssue> = fc.record({
      name: fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
      pinned: pinnedArb,
      latest: semverArb,
      deprecated: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(issueArb, { maxLength: 20 }), fc.integer({ min: 0, max: 12 }), (issues, maxSteps) => {
        const budget = { maxSteps, stepTimeoutMs: 1000 };
        const a = planUpgrades(report(issues), new Set(), budget);
        const b = planUpgrades(report(issues), new Set(), budget);
        expect(a).toEqual(b);
        expect(a.length).toBeLessThanOrEqual(maxSteps);
        for (const step of a) {
          expect(step.tiers).toBeDefined();
          expect(step.tiers!.length).toBeGreaterThan(0);
          if (step.tiers!.length === 2) {
            expect(step.tiers![0]!.tier).toBe(1);
            expect(step.tiers![1]!.tier).toBe(2);
          }
        }
      }),
      { numRuns: 500 },
    );
  });

  it('classify never reports improved or no-change when a green phase turned red without full green', () => {
    const exit = fc.constantFrom(0, 1);
    const phases = fc.record({
      install: fc.record({ exitCode: exit }),
      build: fc.record({ exitCode: exit }),
      test: fc.option(fc.record({ exitCode: exit }), { nil: undefined }),
    });
    fc.assert(
      fc.property(phases, phases, (before, after) => {
        const verdict = classify(before, after);
        const greenAfter =
          after.install.exitCode === 0 && after.build.exitCode === 0 && (after.test === undefined || after.test.exitCode === 0);
        const regressed = (['install', 'build', 'test'] as const).some(
          (n) => before[n]?.exitCode === 0 && after[n] !== undefined && after[n]!.exitCode !== 0,
        );
        if (greenAfter) expect(verdict).toBe('improved');
        else if (regressed) expect(verdict).toBe('regressed');
      }),
      { numRuns: 1000 },
    );
  });
});
