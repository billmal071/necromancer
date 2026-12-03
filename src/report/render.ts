import type { AutopsyReport } from '../autopsy/types.js';
import { redactOutput } from '../autopsy/redact.js';
import type { RiteResult, StepOutcome, UpgradeStep, AttemptInfo } from '../rite/types.js';
import type { Verdict } from './types.js';
import type { AiAttemptRecord, AiRepairResult, PhaseExitCodes } from '../ai/types.js';

const MAX_SNIPPET = 500;

/**
 * Keep the END of long process output. Errors and stack traces come last; the start is usually
 * deprecation warnings. Prepends "…" when anything was cut.
 */
function truncateTail(s: string, maxLen = MAX_SNIPPET): string {
  if (s.length <= maxLen) return s;
  return '…' + s.slice(s.length - maxLen);
}

/** Truncate a string to at most maxLen chars, appending "…" if truncated. */
function truncate(s: string, maxLen = MAX_SNIPPET): string {
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + '…';
}

/** True when at least one AI edit was kept. */
export function hasKeptAiEdits(ai: AiRepairResult | undefined): boolean {
  return ai !== undefined && ai.keptCount > 0;
}

/**
 * Derive the resurrection verdict from a RiteResult, and the optional AI stage.
 * Pure function. `resurrected` still means the final install, build and tests exit 0:
 * after the AI stage that is `ai.green`, which the loop sets only from real exit codes.
 */
export function deriveVerdict(rite: RiteResult, ai?: AiRepairResult): Verdict {
  if (rite.status === 'green' && rite.finalBuildStatus === 'green') {
    return 'resurrected';
  }
  if (ai !== undefined && ai.green && ai.keptCount > 0) {
    return 'resurrected';
  }
  // Nothing needed repair and the build is green: the repo was never dead, so do not call it that.
  if (rite.status === 'nothing-to-do' && rite.finalBuildStatus === 'green') {
    return 'healthy';
  }
  if (rite.stepsExecuted.length > 0) {
    // A reverted attempt left no change on disk, so its green build does not count.
    const anyGreenBuild = rite.stepsExecuted.some(
      (s) => s.build.exitCode === 0 && s.attempt?.reverted !== true,
    );
    if (anyGreenBuild) return 'partial';
  }
  // Kept AI edits that left the build green, but tests (or install) still red.
  if (ai !== undefined && ai.keptCount > 0 && !ai.uncertain && ai.final !== undefined && ai.final.build === 0) {
    return 'partial';
  }
  return 'still-dead';
}

function verdictLine(v: Verdict, ai?: AiRepairResult): string {
  if (hasKeptAiEdits(ai)) {
    if (v === 'resurrected') {
      return (
        '**Resurrected ✅** (resurrected with AI-assisted edits: not a dependency-only result. ' +
        'The edits are in `ai.patch` and need human review.)'
      );
    }
    if (v === 'partial') {
      return (
        '**Partial — needs attention ⚠️** (includes AI-assisted edits that need human review, see `ai.patch`)'
      );
    }
  }
  switch (v) {
    case 'resurrected': return '**Resurrected ✅**';
    case 'healthy':     return '**Already healthy ✅ (nothing needed repair)**';
    case 'partial':     return '**Partial — needs attention ⚠️**';
    case 'still-dead':  return '**Still dead ❌**';
  }
}

function exitCodeCell(code: number): string {
  return code === 0 ? `✅ ${code}` : `❌ ${code}`;
}

/** Short human label for one tier attempt result. */
function resultLabel(attempt: AttemptInfo): string {
  switch (attempt.result) {
    case 'improved':     return 'improved, kept';
    case 'no-change':    return 'no change in results, kept';
    case 'regressed':    return attempt.reverted ? 'regressed, reverted' : 'regressed, revert FAILED';
    case 'no-op':        return 'no-op, installed version unchanged, reverted';
    case 'apply-failed': return attempt.reverted ? 'npm install failed, reverted' : 'npm install failed, revert FAILED';
    case 'timed-out':    return attempt.reverted ? 'timed out, reverted' : 'timed out, revert FAILED';
  }
}

/**
 * Heading text after the package name. Shows a version only when it was
 * actually installed and kept; otherwise states the version is unchanged.
 */
function describeChange(step: UpgradeStep, attempt: AttemptInfo | undefined): string {
  if (attempt === undefined) return `${step.fromVersion} → ${step.toVersion}`;
  const tierLabel = `tier ${attempt.tier}`;
  if (attempt.reverted) {
    return `${step.fromVersion} → ${attempt.requested} not installed (${tierLabel}, reverted, still ${step.fromVersion})`;
  }
  if (attempt.result === 'regressed' || attempt.result === 'apply-failed' || attempt.result === 'timed-out' || attempt.result === 'no-op') {
    return `${step.fromVersion} → ${attempt.requested} not confirmed (${tierLabel}, revert failed, state uncertain)`;
  }
  const installed = attempt.installedVersion !== undefined
    ? `installed ${attempt.installedVersion}`
    : 'installed version not verified';
  return `${step.fromVersion} → ${attempt.requested} (${tierLabel}, ${installed})`;
}

/** One-line, redacted, truncated form of untrusted registry text for the report. */
function oneLine(s: string, maxLen = 300): string {
  // eslint-disable-next-line no-control-regex
  const flat = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return redactOutput(truncate(flat, maxLen));
}

/**
 * Heading for a 'replace' step. A version is shown only when it was read back from
 * node_modules after the attempt was kept.
 */
function describeReplacement(step: UpgradeStep, attempt: AttemptInfo | undefined): string {
  const r = step.replacement;
  if (r === undefined) return step.package;
  if (attempt === undefined) return `replace ${r.oldPackage} with ${r.newPackage}`;
  const tierLabel = `tier ${attempt.tier}`;
  if (attempt.reverted) {
    return `replacing ${r.oldPackage} with ${r.newPackage}@${attempt.requested} not done (${tierLabel}, reverted, ${r.oldPackage} still in place)`;
  }
  if (
    attempt.result === 'regressed' ||
    attempt.result === 'apply-failed' ||
    attempt.result === 'timed-out' ||
    attempt.result === 'no-op'
  ) {
    return `replacing ${r.oldPackage} with ${r.newPackage}@${attempt.requested} not confirmed (${tierLabel}, revert failed, state uncertain)`;
  }
  return attempt.installedVersion !== undefined
    ? `replaced ${r.oldPackage} with ${r.newPackage}@${attempt.installedVersion} (${tierLabel})`
    : `replaced ${r.oldPackage} with ${r.newPackage} (${tierLabel}, installed version not verified)`;
}

function formatStep(outcome: StepOutcome): string {
  const { step, install, build, test, timedOut, attempt } = outcome;
  const lines: string[] = [];
  lines.push(
    step.replacement !== undefined
      ? `### ${describeReplacement(step, attempt)}`
      : `### ${step.package}: ${describeChange(step, attempt)}`,
  );
  lines.push('');

  const reasonLabel = step.reason === 'advisory' && step.advisorySeverity
    ? `advisory (${step.advisorySeverity})`
    : step.reason;
  if (step.replacement !== undefined) {
    lines.push(
      `**Reason:** deprecated. npm says: "${oneLine(step.replacement.deprecationMessage)}" ` +
      `(saved in \`${step.replacement.section}\`)`,
    );
  } else {
    lines.push(`**Reason:** ${reasonLabel}`);
  }
  if (attempt !== undefined) {
    const kind = attempt.kind === 'range' ? 'highest in current major' : 'latest';
    lines.push(`**Tier ${attempt.tier}** (${kind}, requested \`${attempt.requested}\`): ${resultLabel(attempt)}`);
  }

  if (timedOut) {
    lines.push('');
    lines.push('> ⏱️ This step timed out before completing.');
  }

  if (attempt?.result === 'no-op') {
    return lines.join('\n');
  }

  lines.push('');
  lines.push('| Phase   | Exit code |');
  lines.push('|---------|-----------|');
  lines.push(`| install | ${exitCodeCell(install.exitCode)} |`);
  lines.push(`| build   | ${exitCodeCell(build.exitCode)} |`);
  if (test !== undefined) {
    lines.push(`| test    | ${exitCodeCell(test.exitCode)} |`);
  }

  // Show first failing snippet
  const failing = [install, build, test].find((r) => r !== undefined && r.exitCode !== 0);
  if (failing !== undefined && (failing.stderr || failing.stdout)) {
    const snippet = redactOutput(truncateTail(failing.stderr || failing.stdout));
    if (snippet) {
      lines.push('');
      lines.push('```');
      lines.push(snippet);
      lines.push('```');
    }
  }

  return lines.join('\n');
}

/** A code fence longer than any backtick run inside the text, so the text cannot close it. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function codesLine(c: PhaseExitCodes): string {
  const cell = (code: number): string => (code === 0 ? `✅ ${code}` : `❌ ${code}`);
  return `install ${cell(c.install)}, build ${cell(c.build)}` + (c.test !== undefined ? `, test ${cell(c.test)}` : '');
}

function attemptOutcomeLabel(a: AiAttemptRecord): string {
  switch (a.outcome) {
    case 'kept':
      return 'edits kept (more phases exit 0 than before)';
    case 'restored': {
      const why = a.classification === 'regressed'
        ? 'results got worse'
        : 'results did not improve';
      return a.restoreVerified === false
        ? `edits applied, ${why}, restore NOT verified`
        : `edits applied, ${why}, restored byte for byte`;
    }
    case 'rejected': return 'rejected before applying, nothing was written';
    case 'model-error': return 'model error, nothing was written';
    case 'timed-out': return 'model timed out, nothing was written';
    case 'apply-failed': return 'edits could not be applied';
  }
}

/** Markdown for the `## AI-assisted repairs` section. Pure. */
export function buildAiSection(ai: AiRepairResult): string {
  const lines: string[] = [];
  lines.push('## AI-assisted repairs');
  lines.push('');
  lines.push(
    '> ⚠️ Everything in this section was written by a language model, not verified beyond the ' +
    'build and test exit codes, review before use.',
  );
  lines.push('');

  if (ai.status === 'skipped') {
    lines.push(`**Not run:** ${oneLine(ai.skipReason ?? 'no reason recorded')}`);
    lines.push('');
    return lines.join('\n');
  }

  lines.push(`- **Model:** ${oneLine(ai.model ?? 'unknown', 60)}`);
  lines.push(`- **Attempts:** ${ai.attempts.length} of ${ai.attemptsAllowed} allowed, ${ai.keptCount} kept`);
  if (ai.baseline !== undefined) lines.push(`- **Before the AI stage:** ${codesLine(ai.baseline)}`);
  if (ai.final !== undefined) lines.push(`- **After the AI stage:** ${codesLine(ai.final)}`);
  if (ai.stoppedBecause !== undefined) lines.push(`- **Stopped:** ${oneLine(ai.stoppedBecause)}`);
  if (ai.editedFiles.length > 0) {
    lines.push(`- **Kept edits:** \`ai.patch\` (${ai.editedFiles.map((f) => `\`${oneLine(f, 120)}\``).join(', ')})`);
  } else {
    lines.push('- **Kept edits:** none');
  }
  if (ai.uncertain) {
    lines.push(
      '- **State uncertain:** a restore could not be verified, so the files on disk may not match ' +
      'the results above. Do not trust this run.',
    );
  }
  lines.push('');

  for (const a of ai.attempts) {
    lines.push(`### Attempt ${a.attempt}: ${a.outcome}`);
    lines.push('');
    lines.push(`**Outcome:** ${attemptOutcomeLabel(a)}`);
    if (a.detail !== undefined) lines.push(`**Detail:** ${oneLine(a.detail)}`);
    if (a.explanation !== undefined) {
      lines.push(`**Model's explanation (unverified):** ${oneLine(a.explanation, 400).replace(/`/g, "'")}`);
    }
    if (a.exitCodes !== undefined) lines.push(`**Exit codes after the edits:** ${codesLine(a.exitCodes)}`);
    if (a.diff !== '') {
      const shown = redactOutput(a.diff);
      const fence = fenceFor(shown);
      lines.push('');
      lines.push(`${fence}diff`);
      lines.push(shown.replace(/\n$/, ''));
      lines.push(fence);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** Build the full resurrection report Markdown. Pure function — no I/O. */
export function buildReport(autopsy: AutopsyReport, rite: RiteResult, ai?: AiRepairResult): string {
  const verdict = deriveVerdict(rite, ai);
  const repoName = autopsy.repoUrl.replace(/\.git$/, '').split('/').slice(-2).join('/');

  const lines: string[] = [];

  // ── Title ──────────────────────────────────────────────────────────────────
  lines.push(`# Resurrection Report: ${repoName}`);
  lines.push('');
  lines.push(`Generated from autopsy taken at: ${autopsy.clonedAt}`);
  lines.push(`Rite duration: ${(rite.durationMs / 1000).toFixed(1)} s`);
  lines.push('');

  // ── § What was dead ────────────────────────────────────────────────────────
  lines.push('## What was dead');
  lines.push('');
  lines.push(`- **Repo:** ${autopsy.repoUrl}`);
  lines.push(`- **Last commit:** ${autopsy.lastCommit.sha.slice(0, 8)} (${autopsy.lastCommit.date})`);
  lines.push(`- **Repo age:** ~${autopsy.repoAgeMonths} months`);
  lines.push(`- **Node version:** ${autopsy.nodeVersion}`);
  lines.push(`- **Package manager:** ${autopsy.packageManager}`);
  lines.push('');

  lines.push('| Phase   | Exit code |');
  lines.push('|---------|-----------|');
  lines.push(`| install | ${exitCodeCell(autopsy.install.exitCode)} |`);
  lines.push(`| build   | ${exitCodeCell(autopsy.build.exitCode)} |`);
  if (autopsy.test !== undefined) {
    lines.push(`| test    | ${exitCodeCell(autopsy.test.exitCode)} |`);
  }
  lines.push('');

  // Show the first failing phase snippet
  const firstFailing = [autopsy.install, autopsy.build, autopsy.test].find(
    (r) => r !== undefined && r.exitCode !== 0,
  );
  if (firstFailing !== undefined) {
    const snippet = redactOutput(truncateTail(firstFailing.stderr || firstFailing.stdout));
    if (snippet) {
      lines.push('**First failing output:**');
      lines.push('```');
      lines.push(snippet);
      lines.push('```');
      lines.push('');
    }
  }

  const issueCount = autopsy.dependencyIssues.length;
  if (issueCount > 0) {
    lines.push(`**Dependency issues found:** ${issueCount}`);
    lines.push('');
  }

  // ── § What changed ─────────────────────────────────────────────────────────
  lines.push('## What changed');
  lines.push('');

  if (rite.stepsExecuted.length === 0) {
    lines.push('No upgrade steps were executed.');
  } else {
    for (const outcome of rite.stepsExecuted) {
      lines.push(formatStep(outcome));
      lines.push('');
    }
  }

  // ── § AI-assisted repairs (only when --ai was requested) ───────────────────
  if (ai !== undefined) {
    lines.push(buildAiSection(ai));
  }

  // ── § What still needs a human ─────────────────────────────────────────────
  lines.push('## What still needs a human');
  lines.push('');

  if (rite.status === 'green' && rite.finalBuildStatus === 'green') {
    lines.push('Nothing — the build is green.');
  } else if (ai !== undefined && ai.green && ai.keptCount > 0) {
    lines.push(
      'The build and tests pass only with the AI-assisted edits listed above. ' +
      'A human must review `ai.patch` before using it.',
    );
  } else {
    lines.push(`**Final build status:** \`${rite.finalBuildStatus}\``);
    lines.push('');
    if (ai !== undefined && ai.status === 'ran' && ai.final !== undefined) {
      lines.push(
        `**After the AI stage:** ${codesLine(ai.final)}` +
        (ai.keptCount > 0 ? ' (AI-assisted edits were kept, see `ai.patch`)' : ' (no AI edit was kept)'),
      );
      lines.push('');
    }
    const failedSteps = rite.stepsExecuted.filter(
      (s) => s.build.exitCode !== 0 || (s.test !== undefined && s.test.exitCode !== 0),
    );
    if (failedSteps.length > 0) {
      lines.push('**Steps that did not reach green:**');
      for (const s of failedSteps) {
        const pkg = s.step.replacement !== undefined
          ? describeReplacement(s.step, s.attempt)
          : `${s.step.package} (${describeChange(s.step, s.attempt)})`;
        const buildStatus = s.build.exitCode !== 0 ? 'build failed' : '';
        const testStatus = s.test !== undefined && s.test.exitCode !== 0 ? 'tests failed' : '';
        const issues = [buildStatus, testStatus].filter(Boolean).join(', ');
        lines.push(`- ${pkg}: ${issues || 'timed out'}`);
      }
      lines.push('');
    }

    if (rite.stepsPlanned.length > rite.stepsExecuted.length) {
      const skipped = rite.stepsPlanned.length - rite.stepsExecuted.length;
      lines.push(`**${skipped} planned step(s) were not executed** (budget exhausted or early stop).`);
      lines.push('');
    }

    if (rite.errorMessage !== undefined) {
      lines.push(`**Error:** ${redactOutput(rite.errorMessage)}`);
      lines.push('');
    }

    lines.push('A human should review the remaining failures and apply manual fixes.');
  }

  // ── § Verdict ──────────────────────────────────────────────────────────────
  lines.push('');
  lines.push('## Verdict');
  lines.push('');
  lines.push(verdictLine(verdict, ai));
  lines.push('');

  return lines.join('\n');
}

/** Build the PR body Markdown. Pure function — no I/O. */
export function buildPrBody(
  autopsy: AutopsyReport,
  rite: RiteResult,
  reportRelPath: string,
  ai?: AiRepairResult,
): string {
  const repoName = autopsy.repoUrl.replace(/\.git$/, '').split('/').pop() ?? 'repo';

  const lines: string[] = [];
  lines.push(`## chore: resurrect ${repoName}`);
  lines.push('');
  lines.push('Automated resurrection by [Necromancer](https://github.com/wmalachy/necromancer).');
  lines.push('');

  lines.push('### Applied upgrades');
  lines.push('');
  if (rite.stepsExecuted.length === 0) {
    lines.push('No upgrade steps were applied.');
  } else {
    for (const outcome of rite.stepsExecuted) {
      const { step, attempt } = outcome;
      const reasonLabel = step.reason === 'advisory' && step.advisorySeverity
        ? `advisory: ${step.advisorySeverity}`
        : step.reason;
      const status = attempt?.reverted === true ? '↩️' : outcome.build.exitCode === 0 ? '✅' : '❌';
      if (step.replacement !== undefined) {
        lines.push(`- ${status} ${describeReplacement(step, attempt)} (${reasonLabel})`);
        continue;
      }
      lines.push(`- ${status} \`${step.package}\`: ${describeChange(step, attempt)} (${reasonLabel})`);
    }
  }
  lines.push('');

  lines.push('### Full report');
  lines.push('');
  lines.push(`See [report.md](${reportRelPath}).`);
  lines.push('');

  if (hasKeptAiEdits(ai)) {
    lines.push('### AI-assisted edits');
    lines.push('');
    lines.push(
      'Written by a language model, not verified beyond the build and test exit codes, review before use. ' +
      'They are in `ai.patch`, separate from `patch.diff`.',
    );
    lines.push('');
  }

  lines.push('### Reviewer checklist');
  lines.push('');
  lines.push('- [ ] Review the diff in `patch.diff`');
  if (hasKeptAiEdits(ai)) {
    lines.push('- [ ] Read every line of `ai.patch` (model-written, not human-reviewed)');
  }
  lines.push('- [ ] Run `npm test` locally on the patched branch');
  lines.push('- [ ] Confirm no unintended changes were introduced');
  lines.push('- [ ] Approve and merge only if satisfied');
  lines.push('');

  return lines.join('\n');
}
