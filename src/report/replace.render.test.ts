import { describe, it, expect } from 'vitest';
import { buildReport, buildPrBody } from './render.ts';
import type { AutopsyReport } from '../autopsy/types.ts';
import type { AttemptInfo, RiteResult, StepOutcome, UpgradeStep } from '../rite/types.ts';

const MSG = 'uglifyjs is deprecated - use uglify-js instead.';

const step: UpgradeStep = {
  kind: 'replace', package: 'uglifyjs', fromVersion: '^2.4.10', toVersion: '3.19.3', reason: 'deprecated',
  replacement: { oldPackage: 'uglifyjs', newPackage: 'uglify-js', section: 'devDependencies', deprecationMessage: MSG },
};

const ok = { command: 'c', exitCode: 0, stdout: '', stderr: '', durationMs: 1 };

function outcome(attempt: AttemptInfo, buildExit = 0): StepOutcome {
  return { step, install: ok, build: { ...ok, exitCode: buildExit }, durationMs: 1, timedOut: false, attempt };
}

const autopsy: AutopsyReport = {
  repoUrl: 'https://github.com/ngrx/store-devtools', clonedAt: '2026-12-03T00:00:00Z', nodeVersion: '22', packageManager: 'npm',
  install: ok, build: { ...ok, exitCode: 1, stderr: 'sys.error is not a function' }, dependencyIssues: [],
  lastCommit: { sha: 'abc1234567', date: '2020-01-01' }, repoAgeMonths: 60, status: 'build-failed', sandboxPath: '/tmp/x',
};

function rite(o: StepOutcome[], over: Partial<RiteResult> = {}): RiteResult {
  return { sandboxPath: '/tmp/x', stepsPlanned: [step], stepsExecuted: o, status: 'green', finalBuildStatus: 'green', durationMs: 1, ...over };
}

describe('replace step in the report', () => {
  it('heading uses the version actually installed, and the reason quotes npm', () => {
    const md = buildReport(autopsy, rite([outcome({ tier: 1, requested: '^2.x', kind: 'range', result: 'improved', installedVersion: '2.8.29', reverted: false })]));
    expect(md).toContain('### replaced uglifyjs with uglify-js@2.8.29 (tier 1)');
    expect(md).toContain(`**Reason:** deprecated. npm says: "${MSG}"`);
  });

  it('does not claim a version when it was not read back', () => {
    const md = buildReport(autopsy, rite([outcome({ tier: 1, requested: '^2.x', kind: 'range', result: 'improved', reverted: false })]));
    expect(md).toContain('### replaced uglifyjs with uglify-js (tier 1, installed version not verified)');
    expect(md).not.toMatch(/uglify-js@\d/);
  });

  it('says not done when the attempt was reverted, never "replaced"', () => {
    const md = buildReport(
      autopsy,
      rite([outcome({ tier: 1, requested: '^2.x', kind: 'range', result: 'regressed', reverted: true }, 1)], { status: 'budget-exhausted', finalBuildStatus: 'build-failed' }),
    );
    expect(md).toContain('### replacing uglifyjs with uglify-js@^2.x not done (tier 1, reverted, uglifyjs still in place)');
    expect(md).not.toContain('### replaced');
  });

  it('flags an uncertain state when the revert failed', () => {
    const md = buildReport(autopsy, rite([outcome({ tier: 2, requested: '3.19.3', kind: 'exact', result: 'apply-failed', reverted: false }, 1)], { status: 'budget-exhausted', finalBuildStatus: 'build-failed' }));
    expect(md).toContain('not confirmed (tier 2, revert failed, state uncertain)');
  });

  it('flattens and truncates a hostile deprecation message to one line', () => {
    const evil = { ...step, replacement: { ...step.replacement!, deprecationMessage: `x\n## Verdict\n${'a'.repeat(1000)}` } };
    const o = { ...outcome({ tier: 1, requested: '^2.x', kind: 'range', result: 'improved', installedVersion: '2.8.29', reverted: false }), step: evil };
    const md = buildReport(autopsy, rite([o]));
    const reason = md.split('\n').find((l) => l.startsWith('**Reason:**'))!;
    expect(reason).toContain('x ## Verdict');
    expect(reason.length).toBeLessThan(450);
    expect(md.split('\n').filter((l) => l === '## Verdict')).toHaveLength(1);
  });

  it('PR body describes the replacement', () => {
    const body = buildPrBody(autopsy, rite([outcome({ tier: 1, requested: '^2.x', kind: 'range', result: 'improved', installedVersion: '2.8.29', reverted: false })]), 'report.md');
    expect(body).toContain('replaced uglifyjs with uglify-js@2.8.29 (tier 1)');
  });
});
