import { describe, it, expect } from 'vitest';
import { buildReport, buildPrBody, deriveVerdict } from './render.ts';
import type { AutopsyReport } from '../autopsy/types.ts';
import type { AttemptInfo, RiteResult, StepOutcome } from '../rite/types.ts';

const step = { package: 'lodash', fromVersion: '3.10.1', toVersion: '4.17.21', reason: 'outdated' as const };

function outcome(attempt: AttemptInfo, buildExit = 0): StepOutcome {
  return {
    step,
    install: { command: 'i', exitCode: 0, stdout: '', stderr: '', durationMs: 1 },
    build: { command: 'b', exitCode: buildExit, stdout: '', stderr: buildExit ? 'boom' : '', durationMs: 1 },
    durationMs: 1,
    timedOut: false,
    attempt,
  };
}

const autopsy: AutopsyReport = {
  repoUrl: 'https://github.com/example/dead-project',
  clonedAt: '2026-11-24T18:00:00.000Z',
  nodeVersion: '18.0.0',
  packageManager: 'npm',
  install: { command: 'i', exitCode: 1, stdout: '', stderr: 'x', durationMs: 1 },
  build: { command: 'b', exitCode: 1, stdout: '', stderr: 'x', durationMs: 1 },
  dependencyIssues: [],
  lastCommit: { sha: 'abc1234567890', date: '2022-01-15T10:00:00Z' },
  repoAgeMonths: 48,
  status: 'install-failed',
  sandboxPath: '/tmp/x',
};

function rite(stepsExecuted: StepOutcome[], over: Partial<RiteResult> = {}): RiteResult {
  return {
    sandboxPath: '/tmp/x',
    stepsPlanned: [step],
    stepsExecuted,
    status: 'budget-exhausted',
    finalBuildStatus: 'build-failed',
    durationMs: 1000,
    ...over,
  };
}

describe('per-attempt headings', () => {
  it('shows the requested range and the verified installed version for a kept attempt', () => {
    const md = buildReport(
      autopsy,
      rite([outcome({ tier: 1, requested: '^3.x', kind: 'range', result: 'improved', installedVersion: '3.10.1', reverted: false })]),
    );
    expect(md).toContain('### lodash: 3.10.1 → ^3.x (tier 1, installed 3.10.1)');
    expect(md).toContain('**Tier 1** (highest in current major, requested `^3.x`): improved, kept');
  });

  it('says the version was not verified when it could not be read back', () => {
    const md = buildReport(
      autopsy,
      rite([outcome({ tier: 2, requested: '4.17.21', kind: 'exact', result: 'no-change', reverted: false })]),
    );
    expect(md).toContain('### lodash: 3.10.1 → 4.17.21 (tier 2, installed version not verified)');
  });

  it('never claims the version for a reverted attempt', () => {
    const md = buildReport(
      autopsy,
      rite([outcome({ tier: 2, requested: '4.17.21', kind: 'exact', result: 'regressed', reverted: true }, 1)]),
    );
    expect(md).toContain('### lodash: 3.10.1 → 4.17.21 not installed (tier 2, reverted, still 3.10.1)');
    expect(md).toContain('regressed, reverted');
    expect(md).not.toContain('(tier 2, installed');
  });

  it('flags an uncertain state when the revert itself failed', () => {
    const md = buildReport(
      autopsy,
      rite([outcome({ tier: 1, requested: '^3.x', kind: 'range', result: 'regressed', reverted: false }, 1)]),
    );
    expect(md).toContain('revert failed, state uncertain');
    expect(md).toContain('revert FAILED');
  });

  it('omits the phase table for a no-op attempt', () => {
    const md = buildReport(
      autopsy,
      rite([outcome({ tier: 1, requested: '^3.x', kind: 'range', result: 'no-op', reverted: true })]),
    );
    expect(md).toContain('no-op, installed version unchanged, reverted');
    const changed = md.split('## What changed')[1]!.split('## What still needs a human')[0]!;
    expect(changed).not.toContain('| install');
  });

  it('a reverted attempt with a green build does not make the verdict partial', () => {
    const r = rite([outcome({ tier: 1, requested: '^3.x', kind: 'range', result: 'regressed', reverted: true }, 0)]);
    expect(deriveVerdict(r)).toBe('still-dead');
  });

  it('PR body uses the same wording and marks reverted attempts', () => {
    const body = buildPrBody(
      autopsy,
      rite([
        outcome({ tier: 1, requested: '^3.x', kind: 'range', result: 'regressed', reverted: true }, 1),
        outcome({ tier: 2, requested: '4.17.21', kind: 'exact', result: 'improved', installedVersion: '4.17.21', reverted: false }),
      ]),
      'report.md',
    );
    expect(body).toContain('↩️ `lodash`: 3.10.1 → ^3.x not installed (tier 1, reverted, still 3.10.1)');
    expect(body).toContain('✅ `lodash`: 3.10.1 → 4.17.21 (tier 2, installed 4.17.21)');
  });

  it('outcomes without attempt info keep the old heading', () => {
    const o: StepOutcome = { ...outcome({ tier: 1, requested: 'x', kind: 'range', result: 'improved', reverted: false }) };
    delete o.attempt;
    expect(buildReport(autopsy, rite([o]))).toContain('### lodash: 3.10.1 → 4.17.21');
  });
});
