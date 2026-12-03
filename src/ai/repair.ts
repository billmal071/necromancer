/**
 * The AI repair loop. Optional second stage after the deterministic Rite.
 *
 * Guarantees (each covered by src/ai/repair.test.ts):
 *  - never runs unless `sandbox` is true (fail closed, no model call, no executor call);
 *  - the model only returns text; this code validates and applies every edit;
 *  - build and test run through the SAME executor the rite used (the sandbox);
 *  - an attempt is kept only when `classify` says improved, otherwise the snapshot is
 *    restored byte for byte and the restore is verified;
 *  - every attempt is recorded; the raw prompt is never stored.
 */
import { resolve } from 'node:path';
import { runInstall } from '../autopsy/install.js';
import { runBuild } from '../autopsy/build.js';
import { runTests } from '../autopsy/test-runner.js';
import { detectStack } from '../autopsy/detect-stack.js';
import type { Executor, PackageManager, StepResult } from '../autopsy/types.js';
import { classify, isFullyGreen, type PhaseResults } from '../rite/tiers.js';
import type { RiteResult } from '../rite/types.js';
import { unifiedDiff } from './diff.js';
import { selectExcerpts } from './excerpts.js';
import { nodeFs } from './fs.js';
import { buildPrompt, prepareFailingOutput, summarizeRite } from './prompt.js';
import { validateModelOutput } from './validate.js';
import type {
  AiAttemptRecord,
  AiRepairResult,
  DiagnosticModelPort,
  FsPort,
  ModelPort,
  PhaseExitCodes,
} from './types.js';

export const DEFAULT_AI_ATTEMPTS = 3;
export const MAX_AI_ATTEMPTS = 5;
export const DEFAULT_MODEL_TIMEOUT_MS = 180_000;

export const AI_NEEDS_SANDBOX_REASON =
  'AI repair runs only with --sandbox. Nothing was run and the model was not called.';

export interface StackLike {
  hasPackageJson: boolean;
  packageManager: PackageManager;
  buildScript?: string | undefined;
  testScript?: string | undefined;
}

export interface RepairOptions {
  /** Must be true. When false the stage refuses to run (fail closed). */
  sandbox: boolean;
  repoRoot: string;
  model: ModelPort;
  /** Label shown in the report, for example "kiro". */
  modelLabel?: string;
  /** The sandbox executor used for the rite. Required: there is no host fallback. */
  executor: Executor;
  rite: RiteResult;
  maxAttempts?: number;
  modelTimeoutMs?: number;
  fs?: FsPort;
  detect?: (repoRoot: string) => Promise<StackLike>;
}

interface Phases {
  install: StepResult;
  build: StepResult;
  test?: StepResult | undefined;
}

const toCodes = (p: Phases): PhaseExitCodes => ({
  install: p.install.exitCode,
  build: p.build.exitCode,
  ...(p.test !== undefined ? { test: p.test.exitCode } : {}),
});

function firstFailure(p: Phases): { phase: 'build' | 'test'; result: StepResult } | undefined {
  if (p.build.exitCode !== 0) return { phase: 'build', result: p.build };
  if (p.test !== undefined && p.test.exitCode !== 0) return { phase: 'test', result: p.test };
  return undefined;
}

const rawOutput = (r: StepResult): string => [r.stderr, r.stdout].filter((s) => s.length > 0).join('\n');

function clampAttempts(n: number | undefined): number {
  const v = Number.isFinite(n) ? Math.floor(n as number) : DEFAULT_AI_ATTEMPTS;
  return Math.min(MAX_AI_ATTEMPTS, Math.max(1, v));
}

function skipped(allowed: number, reason: string, model?: string, baseline?: PhaseExitCodes): AiRepairResult {
  return {
    status: 'skipped',
    skipReason: reason,
    ...(model !== undefined ? { model } : {}),
    attemptsAllowed: allowed,
    attempts: [],
    keptPatch: '',
    keptCount: 0,
    editedFiles: [],
    ...(baseline !== undefined ? { baseline } : {}),
    green: false,
    uncertain: false,
  };
}

type Snapshot = Map<string, Buffer>;

async function snapshotFiles(fs: FsPort, root: string, paths: string[]): Promise<Snapshot> {
  const snap: Snapshot = new Map();
  for (const p of paths) snap.set(p, await fs.readFile(resolve(root, p)));
  return snap;
}

/**
 * Write the snapshot back, then verify byte for byte by reading it again. A write that
 * throws does not by itself mean the restore failed (the file may never have changed);
 * only the comparison decides. Never throws.
 */
async function restoreAndVerify(fs: FsPort, root: string, snap: Snapshot): Promise<boolean> {
  for (const [p, buf] of snap) {
    try {
      await fs.writeFile(resolve(root, p), buf);
    } catch {
      // verified below
    }
  }
  let ok = true;
  for (const [p, buf] of snap) {
    try {
      if (!(await fs.readFile(resolve(root, p))).equals(buf)) ok = false;
    } catch {
      ok = false;
    }
  }
  return ok;
}

export async function runAiRepair(opts: RepairOptions): Promise<AiRepairResult> {
  const allowed = clampAttempts(opts.maxAttempts);
  const label = opts.modelLabel;

  // Fail closed. No model call, no executor call, no file access.
  if (opts.sandbox !== true) return skipped(allowed, AI_NEEDS_SANDBOX_REASON, label);

  const status = opts.rite.finalBuildStatus;
  if (status === 'green') return skipped(allowed, 'the dependency stage already reached green', label);
  if (status === 'unsupported') return skipped(allowed, 'the stack is not supported', label);
  if (status === 'install-failed') {
    return skipped(allowed, 'the install fails; that is not a failure of the project source code', label);
  }

  const fs = opts.fs ?? nodeFs;
  const root = resolve(opts.repoRoot);
  const detect = opts.detect ?? detectStack;
  const timeoutMs = opts.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;

  let stack: StackLike;
  try {
    stack = await detect(root);
  } catch (err: unknown) {
    return skipped(allowed, `could not read the project: ${String(err)}`, label);
  }
  if (!stack.hasPackageJson) return skipped(allowed, 'no package.json', label);

  // Baseline. Install runs once here (a restore after an upgrade can leave node_modules
  // stale); edits touch source only, so it is not repeated per attempt.
  const install = await runInstall(root, stack.packageManager, opts.executor);
  if (install.exitCode !== 0) {
    return skipped(
      allowed,
      'the install does not succeed here; that is not a failure of the project source code',
      label,
    );
  }
  const build0 = await runBuild(root, stack.buildScript, opts.executor);
  const test0 = await runTests(root, stack.testScript, opts.executor);
  let current: Phases = { install, build: build0, test: test0 };
  const baseline = toCodes(current);
  if (firstFailure(current) === undefined) {
    return skipped(allowed, 'build and tests pass, so there is no failure to repair', label, baseline);
  }

  const attempts: AiAttemptRecord[] = [];
  const originals = new Map<string, string>();
  let uncertain = false;
  let stoppedBecause: string | undefined;

  for (let n = 1; n <= allowed; n++) {
    const failure = firstFailure(current);
    if (failure === undefined) {
      stoppedBecause = 'build and tests are green';
      break;
    }
    const failingRaw = rawOutput(failure.result);

    const excerpts = await selectExcerpts(fs, root, failingRaw);
    if (excerpts.length === 0) {
      if (attempts.length === 0) {
        return skipped(
          allowed,
          'no editable source file could be identified from the failing output',
          label,
          baseline,
        );
      }
      stoppedBecause = 'no editable source file could be identified from the new failing output';
      break;
    }

    // The prompt is built, sent and dropped. It is never stored.
    const prompt = buildPrompt({
      failingPhase: failure.phase,
      failingOutput: prepareFailingOutput(failingRaw),
      riteSummary: summarizeRite(opts.rite, toCodes(current)),
      excerpts,
    });

    let raw = '';
    let thrown: string | undefined;
    try {
      raw = await opts.model.complete(prompt, { timeoutMs });
    } catch (err: unknown) {
      thrown = `model call failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (typeof raw !== 'string' || raw.trim() === '') {
      const diag = (opts.model as Partial<DiagnosticModelPort>).lastError?.();
      const reason = thrown ?? diag ?? 'model returned no output';
      attempts.push({
        attempt: n,
        outcome: /timed out/i.test(reason) ? 'timed-out' : 'model-error',
        detail: reason,
        diff: '',
      });
      continue;
    }

    const verdict = await validateModelOutput(raw, {
      fs,
      repoRoot: root,
      shownPaths: new Set(excerpts.map((e) => e.path)),
    });
    if (!verdict.ok) {
      attempts.push({ attempt: n, outcome: 'rejected', detail: verdict.reason, diff: '' });
      continue;
    }
    const plan = verdict.plan;
    const paths = [...plan.files.keys()].sort();
    const diff = paths
      .map((p) => unifiedDiff(p, plan.files.get(p)!.before, plan.files.get(p)!.after))
      .join('');

    // Snapshot in memory, then apply.
    let snap: Snapshot;
    try {
      snap = await snapshotFiles(fs, root, paths);
    } catch {
      attempts.push({
        attempt: n,
        explanation: plan.explanation,
        outcome: 'apply-failed',
        detail: 'could not snapshot the files, nothing was written',
        diff: '',
      });
      continue;
    }
    for (const [p, buf] of snap) if (!originals.has(p)) originals.set(p, buf.toString('utf8'));

    let writeError: string | undefined;
    for (const p of paths) {
      try {
        await fs.writeFile(resolve(root, p), Buffer.from(plan.files.get(p)!.after, 'utf8'));
      } catch (err: unknown) {
        writeError = `write failed for ${p}: ${err instanceof Error ? err.message : String(err)}`;
        break;
      }
    }
    if (writeError !== undefined) {
      const verified = await restoreAndVerify(fs, root, snap);
      attempts.push({
        attempt: n,
        explanation: plan.explanation,
        outcome: 'apply-failed',
        detail: writeError,
        diff,
        restoreVerified: verified,
      });
      if (!verified) {
        uncertain = true;
        stoppedBecause = 'a restore could not be verified; the files on disk may not match';
        break;
      }
      continue;
    }

    // Judge: same executor, same build and test runners as the rite.
    const build = await runBuild(root, stack.buildScript, opts.executor);
    const test = await runTests(root, stack.testScript, opts.executor);
    const after: Phases = { install: current.install, build, test };
    const classification = classify(current as PhaseResults, after as PhaseResults);

    if (classification === 'improved') {
      attempts.push({
        attempt: n,
        explanation: plan.explanation,
        outcome: 'kept',
        classification,
        diff,
        exitCodes: toCodes(after),
      });
      current = after;
      if (isFullyGreen(after as PhaseResults)) {
        stoppedBecause = 'build and tests are green';
        break;
      }
      continue;
    }

    const verified = await restoreAndVerify(fs, root, snap);
    attempts.push({
      attempt: n,
      explanation: plan.explanation,
      outcome: 'restored',
      classification,
      diff,
      exitCodes: toCodes(after),
      restoreVerified: verified,
    });
    if (!verified) {
      uncertain = true;
      stoppedBecause = 'a restore could not be verified; the files on disk may not match';
      break;
    }
  }

  if (stoppedBecause === undefined) stoppedBecause = `reached the limit of ${allowed} attempt(s)`;

  // Net diff of everything kept, against the files as they were before the stage.
  const editedFiles: string[] = [];
  let keptPatch = '';
  for (const p of [...originals.keys()].sort()) {
    try {
      const now = (await fs.readFile(resolve(root, p))).toString('utf8');
      const d = unifiedDiff(p, originals.get(p)!, now);
      if (d !== '') {
        editedFiles.push(p);
        keptPatch += d;
      }
    } catch {
      uncertain = true;
    }
  }

  return {
    status: 'ran',
    ...(label !== undefined ? { model: label } : {}),
    attemptsAllowed: allowed,
    attempts,
    keptPatch,
    keptCount: attempts.filter((a) => a.outcome === 'kept').length,
    editedFiles,
    baseline,
    final: toCodes(current),
    green: !uncertain && isFullyGreen(current as PhaseResults),
    uncertain,
    stoppedBecause,
  };
}
