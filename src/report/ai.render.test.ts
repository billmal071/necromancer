import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtemp, readFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReport, buildPrBody, buildAiSection, deriveVerdict } from './render.ts';
import type { AutopsyReport } from '../autopsy/types.ts';
import type { RiteResult } from '../rite/types.ts';
import type { AiAttemptRecord, AiRepairResult } from '../ai/types.ts';

const collectPatch = vi.hoisted(() => vi.fn(async (_p: string, _x?: readonly string[]) => 'RITE-PATCH-DIFF'));
vi.mock('./patch.js', () => ({ collectPatch }));

const autopsy: AutopsyReport = {
  repoUrl: 'https://github.com/example/ronin',
  clonedAt: '2026-11-24T18:00:00.000Z',
  nodeVersion: '22.0.0',
  packageManager: 'npm',
  install: { command: 'i', exitCode: 0, stdout: '', stderr: '', durationMs: 1 },
  build: { command: 'b', exitCode: 1, stdout: '', stderr: 'TypeError', durationMs: 1 },
  dependencyIssues: [],
  lastCommit: { sha: 'abc1234567890', date: '2022-01-15T10:00:00Z' },
  repoAgeMonths: 48,
  status: 'build-failed',
  sandboxPath: '/tmp/x',
};

const rite: RiteResult = {
  sandboxPath: '/tmp/x',
  stepsPlanned: [],
  stepsExecuted: [],
  status: 'budget-exhausted',
  finalBuildStatus: 'build-failed',
  durationMs: 1000,
};

const DIFF = '--- a/src/program.ts\n+++ b/src/program.ts\n@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;\n';

const kept: AiAttemptRecord = {
  attempt: 1,
  explanation: 'guard the undefined `argv` entry',
  outcome: 'kept',
  classification: 'improved',
  diff: DIFF,
  exitCodes: { install: 0, build: 0, test: 0 },
};

function ai(over: Partial<AiRepairResult> = {}): AiRepairResult {
  return {
    status: 'ran',
    model: 'kiro',
    attemptsAllowed: 3,
    attempts: [kept],
    keptPatch: DIFF,
    keptCount: 1,
    editedFiles: ['src/program.ts'],
    baseline: { install: 0, build: 1, test: 1 },
    final: { install: 0, build: 0, test: 0 },
    green: true,
    uncertain: false,
    stoppedBecause: 'build and tests are green',
    ...over,
  };
}

beforeEach(() => collectPatch.mockClear());

describe('AI section', () => {
  it('lists every attempt and labels it as model-written and not verified beyond exit codes', () => {
    const md = buildReport(autopsy, rite, ai({
      attempts: [
        { attempt: 1, outcome: 'rejected', detail: 'edit 1: package.json must not be edited', diff: '' },
        { attempt: 2, explanation: 'x', outcome: 'restored', classification: 'no-change', restoreVerified: true, diff: DIFF, exitCodes: { install: 0, build: 1, test: 1 } },
        { ...kept, attempt: 3 },
      ],
    }));
    expect(md).toContain('## AI-assisted repairs');
    expect(md).toContain('written by a language model, not verified beyond the build and test exit codes, review before use');
    expect(md).toContain('### Attempt 1: rejected');
    expect(md).toContain('### Attempt 2: restored');
    expect(md).toContain('### Attempt 3: kept');
    expect(md).toContain('rejected before applying, nothing was written');
    expect(md).toContain('restored byte for byte');
    expect(md).toContain('edit 1: package.json must not be edited');
    expect(md).toContain('```diff');
    expect(md).toContain('-const a = 1;');
    expect(md).toContain('**Model\'s explanation (unverified):**');
    expect(md).toContain('3 of 3 allowed, 1 kept');
    expect(md).toContain('`ai.patch`');
  });

  it('says so when a restore could not be verified', () => {
    const md = buildAiSection(ai({
      uncertain: true,
      green: false,
      attempts: [{ attempt: 1, outcome: 'restored', classification: 'regressed', restoreVerified: false, diff: DIFF }],
    }));
    expect(md).toContain('restore NOT verified');
    expect(md).toContain('State uncertain');
  });

  it('shows a skipped stage with its reason', () => {
    const md = buildAiSection({
      status: 'skipped', skipReason: 'the install fails', attemptsAllowed: 3, attempts: [], keptPatch: '',
      keptCount: 0, editedFiles: [], green: false, uncertain: false,
    });
    expect(md).toContain('**Not run:** the install fails');
    expect(md).toContain('written by a language model');
  });

  it('is absent when --ai was not used, and the rest of the report is unchanged', () => {
    const md = buildReport(autopsy, rite);
    expect(md).not.toContain('AI-assisted');
    expect(md).toBe(buildReport(autopsy, rite, undefined));
  });

  it('cannot be broken out of by model text: fences grow, control characters and backticks are neutralised', () => {
    const md = buildAiSection(ai({
      attempts: [{ ...kept, explanation: 'line1\nline2 ```evil``` <b>x</b>', diff: '-a\n+```\n+````\n' }],
    }));
    expect(md).toContain('`````diff'); // longer than the longest run (4) in the diff
    expect(md).not.toContain('line1\nline2');
    expect(md).not.toContain('```evil');
  });

  it('redacts secrets and home paths', () => {
    const md = buildAiSection(ai({
      attempts: [{ ...kept, diff: '+const t = "ghp_abcdefghijklmnop"; // /Users/bob/x\n' }],
    }));
    expect(md).not.toContain('ghp_abcdefghijklmnop');
    expect(md).not.toContain('/Users/bob');
  });
});

describe('verdict wording', () => {
  it('a kept, green AI result is resurrected and the line says "resurrected with AI-assisted edits"', () => {
    expect(deriveVerdict(rite, ai())).toBe('resurrected');
    const md = buildReport(autopsy, rite, ai());
    const verdictPart = md.slice(md.indexOf('## Verdict'));
    expect(verdictPart).toContain('resurrected with AI-assisted edits');
    expect(md).toContain('A human must review `ai.patch`');
  });

  it('a dependency-only resurrection never carries the AI wording', () => {
    const green: RiteResult = { ...rite, status: 'green', finalBuildStatus: 'green' };
    const md = buildReport(autopsy, green);
    expect(md.slice(md.indexOf('## Verdict'))).not.toContain('AI-assisted');
    expect(deriveVerdict(green)).toBe('resurrected');
  });

  it('resurrected needs a green final state: kept edits that are not green stay partial, never resurrected', () => {
    const notGreen = ai({ green: false, final: { install: 0, build: 0, test: 1 } });
    expect(deriveVerdict(rite, notGreen)).toBe('partial');
    const md = buildReport(autopsy, rite, notGreen);
    expect(md.slice(md.indexOf('## Verdict'))).toContain('includes AI-assisted edits');
    expect(md.slice(md.indexOf('## Verdict'))).not.toMatch(/resurrected with AI/i);
  });

  it('an uncertain state never becomes resurrected or partial', () => {
    expect(deriveVerdict(rite, ai({ green: false, uncertain: true }))).toBe('still-dead');
  });

  it('with no kept edit the verdict is the dependency-only one', () => {
    const none = ai({ keptCount: 0, keptPatch: '', editedFiles: [], green: false, final: { install: 0, build: 1, test: 1 }, attempts: [{ attempt: 1, outcome: 'restored', classification: 'no-change', restoreVerified: true, diff: DIFF }] });
    expect(deriveVerdict(rite, none)).toBe('still-dead');
    expect(buildReport(autopsy, rite, none).slice(-200)).not.toContain('AI-assisted edits');
  });
});

describe('PR body', () => {
  it('flags kept AI edits and adds a checklist item', () => {
    const body = buildPrBody(autopsy, rite, 'report.md', ai());
    expect(body).toContain('### AI-assisted edits');
    expect(body).toContain('Read every line of `ai.patch`');
  });

  it('is unchanged without AI edits', () => {
    expect(buildPrBody(autopsy, rite, 'report.md')).not.toContain('ai.patch');
  });
});

describe('writeReport', () => {
  async function runWrite(result: AiRepairResult | undefined) {
    const { writeReport } = await import('./writer.ts');
    const dir = await mkdtemp(join(tmpdir(), 'necro-report-'));
    const out = await writeReport(autopsy, rite, dir, result);
    return { dir, out };
  }

  it('writes ai.patch with exactly the kept diff, and keeps AI-edited files out of patch.diff', async () => {
    const { dir, out } = await runWrite(ai());
    try {
      expect(await readFile(join(dir, 'ai.patch'), 'utf-8')).toBe(DIFF);
      expect(out.aiPatchPath).toBe(join(dir, 'ai.patch'));
      expect(out.aiAssisted).toBe(true);
      expect(out.verdict).toBe('resurrected');
      expect(collectPatch).toHaveBeenCalledWith('/tmp/x', ['src/program.ts']);
      expect(await readFile(join(dir, 'patch.diff'), 'utf-8')).toBe('RITE-PATCH-DIFF');
      expect(await readFile(join(dir, 'report.md'), 'utf-8')).toContain('resurrected with AI-assisted edits');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('writes no ai.patch when nothing was kept', async () => {
    const { dir, out } = await runWrite(ai({ keptCount: 0, keptPatch: '', editedFiles: [], green: false }));
    try {
      await expect(access(join(dir, 'ai.patch'))).rejects.toThrow();
      expect(out.aiPatchPath).toBeUndefined();
      expect(out.aiAssisted).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('without --ai nothing about AI is written or returned', async () => {
    const { dir, out } = await runWrite(undefined);
    try {
      await expect(access(join(dir, 'ai.patch'))).rejects.toThrow();
      expect('aiAssisted' in out).toBe(false);
      expect(collectPatch).toHaveBeenCalledWith('/tmp/x', []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
