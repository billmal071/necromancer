import { writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execa } from 'execa';
import { runInstall } from '../autopsy/install.js';
import { runBuild } from '../autopsy/build.js';
import { runTests } from '../autopsy/test-runner.js';
import { detectStack } from '../autopsy/detect-stack.js';
import { resolveExitCode } from '../autopsy/exit-code.js';
import { planUpgrades, DEFAULT_BUDGET } from './planner.js';
import { VALID_PACKAGE_NAME } from './package-name.js';
import { findReplacementSteps } from './replace-plan.js';
import {
  VALID_SEMVER,
  isValidSpec,
  classify,
  isFullyGreen,
  type PhaseResults,
} from './tiers.js';
import type { AutopsyReport, Executor } from '../autopsy/types.js';
import type {
  RiteOptions,
  RiteResult,
  RiteBudget,
  StepOutcome,
  UpgradeStep,
  UpgradeTier,
  AttemptInfo,
  ReplacementInfo,
} from './types.js';

function resolveBudget(partial?: Partial<RiteBudget>): RiteBudget {
  return {
    maxSteps: partial?.maxSteps ?? DEFAULT_BUDGET.maxSteps,
    stepTimeoutMs: partial?.stepTimeoutMs ?? DEFAULT_BUDGET.stepTimeoutMs,
  };
}

/**
 * Package-name regex lives in ./package-name.ts (shared with the replacement parser and the
 * sandbox argv validator).
 *
 * Spec: either a strict exact semver (major.minor.patch with optional
 * pre-release and build metadata) or a strict tier-1 range (`^N.x` or
 * `~0.M.x`). See tiers.ts. Anything else is rejected.
 */
/** Two different nonexistent files: npm refuses a config where both point at one path. */
const HOST_NPM_USERCONFIG = '/nonexistent/user.npmrc';
const HOST_NPM_GLOBALCONFIG = '/nonexistent/global.npmrc';

/** Files snapshotted before each attempt and restored on regression. Never uses git. */
export const SNAPSHOT_FILES = [
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
] as const;

/**
 * Validate a package name and version spec against strict regexes.
 * Returns an error string if invalid, or undefined if valid.
 */
function validateUpgradeInput(pkg: string, spec: string): string | undefined {
  if (!VALID_PACKAGE_NAME.test(pkg)) {
    return `Invalid package name: ${JSON.stringify(pkg)}`;
  }
  if (!isValidSpec(spec)) {
    return `Invalid version: ${JSON.stringify(spec)}`;
  }
  return undefined;
}

type Snapshot = Map<string, Buffer | string | null>;

/** Read each snapshot file into memory. A missing (or unreadable) file is stored as null. */
async function takeSnapshot(sandboxPath: string): Promise<Snapshot> {
  const snap: Snapshot = new Map();
  for (const name of SNAPSHOT_FILES) {
    try {
      const content = (await readFile(join(sandboxPath, name))) as Buffer | string | undefined;
      snap.set(name, content === undefined ? null : content);
    } catch {
      snap.set(name, null);
    }
  }
  return snap;
}

/**
 * Put every snapshot file back. A file that did not exist before is removed.
 * Returns an error string if any file could not be restored; never throws.
 */
async function restoreSnapshot(sandboxPath: string, snap: Snapshot): Promise<string | undefined> {
  const errors: string[] = [];
  for (const [name, content] of snap) {
    const path = join(sandboxPath, name);
    try {
      if (content === null) {
        await rm(path, { force: true });
      } else {
        await writeFile(path, content);
      }
    } catch (err: unknown) {
      errors.push(`${name}: ${String(err)}`);
    }
  }
  return errors.length > 0 ? `restore failed: ${errors.join('; ')}` : undefined;
}

/**
 * Version actually installed in node_modules, or undefined when it cannot be
 * read or is not a strict semver. The package name is validated before the path
 * is built so repo-controlled names cannot traverse.
 */
async function readInstalledVersion(sandboxPath: string, pkg: string): Promise<string | undefined> {
  if (!VALID_PACKAGE_NAME.test(pkg)) return undefined;
  try {
    const raw = await readFile(join(sandboxPath, 'node_modules', pkg, 'package.json'), 'utf-8');
    if (typeof raw !== 'string') return undefined;
    const version = (JSON.parse(raw) as { version?: unknown }).version;
    return typeof version === 'string' && VALID_SEMVER.test(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

type ApplyResult = { timedOut: boolean; error?: string };

/**
 * Run one npm command (always with --ignore-scripts in the argv built by the callers).
 * When an executor is provided (sandbox mode) it routes through it so the command runs inside
 * Docker with registry-only network access and .npmrc isolation. Never throws.
 */
async function runNpmCommand(
  sandboxPath: string,
  npmArgs: string[],
  timeoutMs: number,
  executor?: Executor,
): Promise<ApplyResult> {
  const label = `npm ${npmArgs[0] ?? ''}`;
  try {
    if (executor !== undefined) {
      // Route through the sandbox executor — runs inside Docker with the
      // upgrade phase (bridge network, .npmrc isolation env vars).
      const result = await executor('npm', npmArgs, sandboxPath, timeoutMs);
      if (result.exitCode !== 0) {
        const timedOut = result.stderr.toLowerCase().includes('timed out');
        return { timedOut, error: result.stderr || result.stdout || `${label} exited with code ${result.exitCode}` };
      }
      return { timedOut: false };
    }

    // Host path: still run with --ignore-scripts to prevent lifecycle execution.
    // User-level and global npm config are pointed at two DIFFERENT nonexistent files
    // (npm rejects the same path for both). A project-level .npmrc is still read.
    const result = await execa('npm', npmArgs, {
      cwd: sandboxPath,
      timeout: timeoutMs,
      reject: false,
      env: {
        npm_config_userconfig: HOST_NPM_USERCONFIG,
        npm_config_globalconfig: HOST_NPM_GLOBALCONFIG,
      },
    });
    if (result.timedOut === true) {
      return { timedOut: true, error: `${label} timed out after ${timeoutMs}ms` };
    }
    const exitCode = resolveExitCode(result);
    if (exitCode !== 0) {
      const detail = result.stderr || result.stdout || `${label} exited with code ${exitCode}`;
      return { timedOut: false, error: detail };
    }
    return { timedOut: false };
  } catch (err: unknown) {
    const msg = String(err);
    const timedOut =
      (err as { timedOut?: unknown } | null)?.timedOut === true ||
      msg.includes('timed out') ||
      msg.includes('ETIMEDOUT');
    return { timedOut, error: msg };
  }
}

/**
 * Install a specific package version or range.
 * Validates name and spec first. Never throws.
 */
async function applyUpgrade(
  sandboxPath: string,
  pkg: string,
  spec: string,
  timeoutMs: number,
  executor?: Executor,
): Promise<ApplyResult> {
  // Validate inputs before constructing any argv
  const validationError = validateUpgradeInput(pkg, spec);
  if (validationError !== undefined) {
    return { timedOut: false, error: validationError };
  }

  return runNpmCommand(
    sandboxPath,
    ['install', `${pkg}@${spec}`, '--save', '--legacy-peer-deps', '--ignore-scripts'],
    timeoutMs,
    executor,
  );
}

/**
 * Replace a deprecated package: install the replacement into the same section, then uninstall
 * the old package. Both names and the spec are validated before any argv is built. Any failure
 * (including the uninstall) is returned as an error so the caller restores the snapshot.
 * Never throws.
 */
async function applyReplacement(
  sandboxPath: string,
  replacement: ReplacementInfo,
  spec: string,
  timeoutMs: number,
  executor?: Executor,
): Promise<ApplyResult> {
  const { oldPackage, newPackage, section } = replacement;
  const newError = validateUpgradeInput(newPackage, spec);
  if (newError !== undefined) return { timedOut: false, error: newError };
  const oldError = validateUpgradeInput(oldPackage, '1.0.0');
  if (oldError !== undefined) return { timedOut: false, error: oldError };
  if (oldPackage === newPackage) {
    return { timedOut: false, error: 'Replacement is the same package' };
  }
  if (section !== 'dependencies' && section !== 'devDependencies') {
    return { timedOut: false, error: `Invalid dependency section: ${JSON.stringify(section)}` };
  }

  const installed = await runNpmCommand(
    sandboxPath,
    [
      'install',
      `${newPackage}@${spec}`,
      section === 'devDependencies' ? '--save-dev' : '--save',
      // Same as the baseline install fallback: old projects often have unsatisfiable peer ranges.
      '--legacy-peer-deps',
      '--ignore-scripts',
    ],
    timeoutMs,
    executor,
  );
  if (installed.timedOut || installed.error !== undefined) return installed;

  return runNpmCommand(sandboxPath, ['uninstall', oldPackage, '--legacy-peer-deps', '--ignore-scripts'], timeoutMs, executor);
}

/**
 * Execute the rite: plan upgrades, apply them one at a time, re-run build, stop when green.
 * Never throws; always returns a RiteResult.
 *
 * @param report   The autopsy report from the pipeline.
 * @param options  Optional rite options including budget, locked packages, and executor.
 */
export async function runRite(
  report: AutopsyReport,
  options?: RiteOptions,
): Promise<RiteResult> {
  const start = Date.now();
  const budget = resolveBudget(options?.budget);
  const lockedPackages = options?.lockedPackages ?? new Set<string>();
  const executor: Executor | undefined = options?.executor;
  const sandboxPath = report.sandboxPath;

  if (report.status === 'unsupported') {
    return makeResult(sandboxPath, [], [], 'unsupported', report.status, start, 'Stack is not supported');
  }

  if (report.status === 'green') {
    return makeResult(sandboxPath, [], [], 'nothing-to-do', report.status, start);
  }

  // Detect stack once to get build/test scripts
  const stack = await detectStack(sandboxPath);

  // Deprecated direct dependencies named in the baseline failure (read-only registry lookups
  // on the host; never throws). Empty when nothing applies.
  const replacements = await findReplacementSteps(
    report,
    lockedPackages,
    options?.metadataExecutor,
  );

  const plan = planUpgrades(report, lockedPackages, budget, replacements);

  if (plan.length === 0) {
    return makeResult(sandboxPath, plan, [], 'nothing-to-do', report.status, start);
  }

  const executed: StepOutcome[] = [];
  type BuildStatus = 'green' | 'install-failed' | 'build-failed' | 'test-failed' | 'unsupported';

  // State of the files currently on disk (what a kept attempt leaves behind).
  let current: PhaseResults = {
    install: report.install,
    build: report.build,
    test: report.test,
  };
  let finalBuildStatus: BuildStatus = report.status as BuildStatus;
  let attempts = 0;
  let green = false;

  stepLoop:
  for (const step of plan) {
    const tiers: UpgradeTier[] =
      step.tiers ?? [{ tier: 2, spec: step.toVersion, kind: 'exact' }];

    for (const tier of tiers) {
      // Each tier attempt counts once against the budget.
      if (attempts >= budget.maxSteps) break stepLoop;
      attempts++;

      const attemptStart = Date.now();
      const replacement = step.kind === 'replace' ? step.replacement : undefined;
      // The package whose installed version is read back: the new one for a replacement.
      const target = replacement?.newPackage ?? step.package;
      const command = replacement !== undefined
        ? `npm install ${replacement.newPackage}@${tier.spec} && npm uninstall ${replacement.oldPackage}`
        : `npm install ${step.package}@${tier.spec}`;
      const snapshot = await takeSnapshot(sandboxPath);
      const versionBefore = await readInstalledVersion(sandboxPath, target);

      const base = { tier: tier.tier, requested: tier.spec, kind: tier.kind } as const;

      // Apply the change (always --ignore-scripts; routes through executor in sandbox mode)
      const { timedOut, error: applyError } = step.kind === 'replace'
        ? replacement === undefined
          ? { timedOut: false, error: 'Replace step without replacement data' }
          : await applyReplacement(sandboxPath, replacement, tier.spec, budget.stepTimeoutMs, executor)
        : await applyUpgrade(sandboxPath, step.package, tier.spec, budget.stepTimeoutMs, executor);

      if (timedOut || applyError !== undefined) {
        // Never re-run install/build/test as if the upgrade had been applied.
        const restoreError = await restoreSnapshot(sandboxPath, snapshot);
        const failed = emptyStepResult(command);
        const stderr = [applyError ?? 'timed out', restoreError].filter(Boolean).join('\n');
        const attempt: AttemptInfo = {
          ...base,
          result: timedOut ? 'timed-out' : 'apply-failed',
          reverted: restoreError === undefined,
        };
        executed.push({
          step,
          install: { ...failed, stderr },
          build: emptyStepResult(''),
          timedOut,
          durationMs: Date.now() - attemptStart,
          attempt,
        });
        continue;
      }

      // The pinned version may already be the highest in the range: nothing changed.
      // Not applicable to a replacement: the uninstall changes state even when the new package
      // was already present.
      const versionAfterApply = await readInstalledVersion(sandboxPath, target);
      if (
        replacement === undefined &&
        versionBefore !== undefined &&
        versionAfterApply !== undefined &&
        versionBefore === versionAfterApply
      ) {
        const restoreError = await restoreSnapshot(sandboxPath, snapshot);
        const noop = emptyStepResult(command);
        executed.push({
          step,
          install: { ...noop, stderr: restoreError ?? '' },
          build: emptyStepResult(''),
          timedOut: false,
          durationMs: Date.now() - attemptStart,
          attempt: {
            ...base,
            result: 'no-op',
            installedVersion: versionAfterApply,
            reverted: restoreError === undefined,
          },
        });
        continue;
      }

      // Re-run install + build + test, routing through executor if provided
      const install = await runInstall(sandboxPath, stack.packageManager, executor);
      const build = await runBuild(sandboxPath, stack.buildScript, executor);
      const test = await runTests(sandboxPath, stack.testScript, executor);
      const after: PhaseResults = { install, build, test };

      const verdict = classify(current, after);
      let reverted = false;
      if (verdict === 'regressed') {
        const restoreError = await restoreSnapshot(sandboxPath, snapshot);
        reverted = restoreError === undefined;
      }

      // Only a version read back after the verification install is reported.
      const installedVersion = await readInstalledVersion(sandboxPath, target);
      const attempt: AttemptInfo = {
        ...base,
        result: verdict,
        reverted,
      };
      if (installedVersion !== undefined && verdict !== 'regressed') {
        attempt.installedVersion = installedVersion;
      }

      const outcome: StepOutcome = {
        step,
        install,
        build,
        test,
        durationMs: Date.now() - attemptStart,
        timedOut: false,
        attempt,
      };
      executed.push(outcome);

      if (verdict === 'regressed') continue; // files restored; state unchanged

      // improved or no-change: the changed files stay, so the baseline moves.
      current = after;
      finalBuildStatus = statusOf(after);

      if (isFullyGreen(after)) {
        green = true;
        break stepLoop;
      }
      if (verdict === 'improved') break; // tier 2 only runs if tier 1 did not improve
    }
  }

  if (green) {
    const result = makeResult(sandboxPath, plan, executed, 'green', 'green', start);
    await writeRiteResult(result);
    return result;
  }

  const result = makeResult(sandboxPath, plan, executed, 'budget-exhausted', finalBuildStatus, start);
  await writeRiteResult(result);
  return result;
}

function statusOf(r: PhaseResults): 'green' | 'install-failed' | 'build-failed' | 'test-failed' {
  if (r.install.exitCode !== 0) return 'install-failed';
  if (r.build.exitCode !== 0) return 'build-failed';
  if (r.test != null && r.test.exitCode !== 0) return 'test-failed';
  return 'green';
}

function makeResult(
  sandboxPath: string,
  plan: UpgradeStep[],
  executed: StepOutcome[],
  status: RiteResult['status'],
  finalBuildStatus: AutopsyReport['status'],
  startMs: number,
  errorMessage?: string,
): RiteResult {
  const result: RiteResult = {
    sandboxPath,
    stepsPlanned: plan,
    stepsExecuted: executed,
    status,
    finalBuildStatus,
    durationMs: Date.now() - startMs,
  };
  if (errorMessage !== undefined) {
    result.errorMessage = errorMessage;
  }
  return result;
}

async function writeRiteResult(result: RiteResult): Promise<void> {
  if (!result.sandboxPath) return;
  try {
    await writeFile(
      join(result.sandboxPath, 'rite-result.json'),
      JSON.stringify(result, null, 2),
      'utf-8',
    );
  } catch {
    // best-effort: don't fail the rite if write fails
  }
}

function emptyStepResult(command: string) {
  return {
    command,
    exitCode: 1,
    stdout: '',
    stderr: '',
    durationMs: 0,
  };
}
