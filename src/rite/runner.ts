import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execa } from 'execa';
import { runInstall } from '../autopsy/install.js';
import { runBuild } from '../autopsy/build.js';
import { runTests } from '../autopsy/test-runner.js';
import { detectStack } from '../autopsy/detect-stack.js';
import { resolveExitCode } from '../autopsy/exit-code.js';
import { planUpgrades, DEFAULT_BUDGET } from './planner.js';
import type { AutopsyReport, Executor } from '../autopsy/types.js';
import type {
  RiteOptions,
  RiteResult,
  RiteBudget,
  StepOutcome,
  UpgradeStep,
} from './types.js';

function resolveBudget(partial?: Partial<RiteBudget>): RiteBudget {
  return {
    maxSteps: partial?.maxSteps ?? DEFAULT_BUDGET.maxSteps,
    stepTimeoutMs: partial?.stepTimeoutMs ?? DEFAULT_BUDGET.stepTimeoutMs,
  };
}

/**
 * Strict validation regexes for package name and version.
 *
 * Package name: follows npm naming rules — lowercase, no spaces, allows
 * scoped packages (@scope/name). Rejects any argument that starts with '-'
 * (would be interpreted as a flag) and any shell metacharacters.
 *
 * Version: strict semver (major.minor.patch with optional pre-release and
 * build metadata). Rejects anything with whitespace or shell metacharacters.
 */
const VALID_PACKAGE_NAME =
  /^(?:@[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?\/)?[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

const VALID_SEMVER =
  /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9._-]+)?(?:\+[a-zA-Z0-9._-]+)?$/;

/** Two different nonexistent files: npm refuses a config where both point at one path. */
const HOST_NPM_USERCONFIG = '/nonexistent/user.npmrc';
const HOST_NPM_GLOBALCONFIG = '/nonexistent/global.npmrc';

/**
 * Validate a package name and version against strict regexes.
 * Returns an error string if invalid, or undefined if valid.
 */
function validateUpgradeInput(pkg: string, version: string): string | undefined {
  if (!VALID_PACKAGE_NAME.test(pkg)) {
    return `Invalid package name: ${JSON.stringify(pkg)}`;
  }
  if (!VALID_SEMVER.test(version)) {
    return `Invalid version: ${JSON.stringify(version)}`;
  }
  return undefined;
}

/**
 * Install a specific package version.
 *
 * Always adds --ignore-scripts to prevent lifecycle script execution.
 * When an executor is provided (sandbox mode), routes through it so the
 * install runs inside Docker with registry-only network access and
 * .npmrc isolation. Never throws.
 */
async function applyUpgrade(
  sandboxPath: string,
  step: UpgradeStep,
  timeoutMs: number,
  executor?: Executor,
): Promise<{ timedOut: boolean; error?: string }> {
  // Validate inputs before constructing any argv
  const validationError = validateUpgradeInput(step.package, step.toVersion);
  if (validationError !== undefined) {
    return { timedOut: false, error: validationError };
  }

  const upgradeArgs = [
    'install',
    `${step.package}@${step.toVersion}`,
    '--save',
    '--legacy-peer-deps',
    '--ignore-scripts',
  ];

  try {
    if (executor !== undefined) {
      // Route through the sandbox executor — runs inside Docker with the
      // upgrade phase (bridge network, .npmrc isolation env vars).
      const result = await executor('npm', upgradeArgs, sandboxPath, timeoutMs);
      if (result.exitCode !== 0) {
        const timedOut = result.stderr.toLowerCase().includes('timed out');
        return { timedOut, error: result.stderr || result.stdout };
      }
      return { timedOut: false };
    }

    // Host path: still run with --ignore-scripts to prevent lifecycle execution.
    // User-level and global npm config are pointed at two DIFFERENT nonexistent files
    // (npm rejects the same path for both). A project-level .npmrc is still read.
    const result = await execa('npm', upgradeArgs, {
      cwd: sandboxPath,
      timeout: timeoutMs,
      reject: false,
      env: {
        npm_config_userconfig: HOST_NPM_USERCONFIG,
        npm_config_globalconfig: HOST_NPM_GLOBALCONFIG,
      },
    });
    if (result.timedOut === true) {
      return { timedOut: true, error: `npm install timed out after ${timeoutMs}ms` };
    }
    const exitCode = resolveExitCode(result);
    if (exitCode !== 0) {
      const detail = result.stderr || result.stdout || `npm install exited with code ${exitCode}`;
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

  const plan = planUpgrades(report, lockedPackages, budget);

  if (plan.length === 0) {
    return makeResult(sandboxPath, plan, [], 'nothing-to-do', report.status, start);
  }

  const executed: StepOutcome[] = [];
  // Use a string union type explicitly to avoid control-flow narrowing from report.status
  let finalBuildStatus: 'green' | 'install-failed' | 'build-failed' | 'test-failed' | 'unsupported' = report.status as 'green' | 'install-failed' | 'build-failed' | 'test-failed' | 'unsupported';

  for (const step of plan) {
    const stepStart = Date.now();

    // Apply the upgrade (always adds --ignore-scripts; routes through executor in sandbox mode)
    const { timedOut, error: applyError } = await applyUpgrade(sandboxPath, step, budget.stepTimeoutMs, executor);

    if (timedOut) {
      const emptyStep = emptyStepResult(`npm install ${step.package}@${step.toVersion}`);
      executed.push({
        step,
        install: { ...emptyStep, stderr: applyError ?? 'timed out' },
        build: emptyStepResult(''),
        timedOut: true,
        durationMs: Date.now() - stepStart,
      });
      continue;
    }

    // The upgrade itself failed (invalid input, non-zero exit): record it and move on.
    // Never re-run install/build/test as if the upgrade had been applied.
    if (applyError !== undefined) {
      const failed = emptyStepResult(`npm install ${step.package}@${step.toVersion}`);
      executed.push({
        step,
        install: { ...failed, stderr: applyError },
        build: emptyStepResult(''),
        timedOut: false,
        durationMs: Date.now() - stepStart,
      });
      continue;
    }

    // Re-run install + build + test, routing through executor if provided
    const install = await runInstall(sandboxPath, stack.packageManager, executor);
    const build = await runBuild(sandboxPath, stack.buildScript, executor);
    const test = await runTests(sandboxPath, stack.testScript, executor);

    const outcome: StepOutcome = {
      step,
      install,
      build,
      test,
      durationMs: Date.now() - stepStart,
      timedOut: false,
    };
    executed.push(outcome);

    // Determine new status
    if (install.exitCode !== 0) {
      finalBuildStatus = 'install-failed';
    } else if (build.exitCode !== 0) {
      finalBuildStatus = 'build-failed';
    } else if (test != null && test.exitCode !== 0) {
      finalBuildStatus = 'test-failed';
    } else {
      finalBuildStatus = 'green';
    }

    if (finalBuildStatus === 'green') {
      const result = makeResult(sandboxPath, plan, executed, 'green', 'green', start);
      await writeRiteResult(result);
      return result;
    }
  }

  const riteStatus = finalBuildStatus === 'green' ? 'green' : 'budget-exhausted';
  const result = makeResult(sandboxPath, plan, executed, riteStatus, finalBuildStatus, start);
  await writeRiteResult(result);
  return result;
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
