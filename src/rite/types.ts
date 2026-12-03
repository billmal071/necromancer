import type { AutopsyReport, Executor, Severity, StepResult } from '../autopsy/types.js';

export type { AutopsyReport, Severity, StepResult };

/**
 * One way of upgrading a package. Tier 1 stays inside the pinned major
 * (a strict `^N.x` / `~0.M.x` range). Tier 2 is the exact latest version.
 */
export interface UpgradeTier {
  tier: 1 | 2;
  /** Range (tier 1) or exact version (tier 2), already validated by shape. */
  spec: string;
  kind: 'range' | 'exact';
}

/** Section of package.json a dependency lives in. */
export type DependencySection = 'dependencies' | 'devDependencies';

/** Extra data carried by a 'replace' step: swap a deprecated package for the one npm names. */
export interface ReplacementInfo {
  oldPackage: string;
  newPackage: string;
  /** Where the old package lived; the replacement is saved to the same section. */
  section: DependencySection;
  /** The npm deprecation message, quoted in the report. Untrusted text. */
  deprecationMessage: string;
}

/** A single upgrade action the runner will apply to the sandbox. */
export interface UpgradeStep {
  /** Absent means a plain version upgrade. For 'replace', `package` is the OLD package. */
  kind?: 'replace';
  replacement?: ReplacementInfo;
  package: string;
  fromVersion: string;
  /** The latest version (the tier 2 target). */
  toVersion: string;
  reason: 'outdated' | 'advisory' | 'deprecated';
  advisorySeverity?: 'critical' | 'high' | 'moderate' | 'low';
  /** Ordered attempts: tier 1 first, then tier 2. Set by the planner. */
  tiers?: UpgradeTier[];
}

/** What happened to one tier attempt. */
export type AttemptResult =
  | 'improved'
  | 'no-change'
  | 'regressed'
  | 'no-op'
  | 'apply-failed'
  | 'timed-out';

/** Per-attempt record shown in the report. */
export interface AttemptInfo {
  tier: 1 | 2;
  /** The range or version that was requested from npm. */
  requested: string;
  kind: 'range' | 'exact';
  result: AttemptResult;
  /** Version read back from node_modules after the install. Undefined = not verified. */
  installedVersion?: string;
  /** True when package.json and lockfiles were restored from the snapshot. */
  reverted: boolean;
}

/** Outcome of executing one tier attempt of an UpgradeStep in the sandbox. */
export interface StepOutcome {
  step: UpgradeStep;
  install: StepResult;
  build: StepResult;
  test?: StepResult;
  durationMs: number;
  timedOut: boolean;
  attempt?: AttemptInfo;
}

/** Caller-tunable limits for the rite runner. */
export interface RiteBudget {
  /** Maximum number of upgrade steps to attempt. Default: 10. */
  maxSteps: number;
  /** Wall-clock timeout in ms per step. Default: 120_000. */
  stepTimeoutMs: number;
}

/** Top-level options passed to runRite. */
export interface RiteOptions {
  /** Package names the planner must never modify. */
  lockedPackages?: Set<string>;
  /** Override budget defaults. */
  budget?: Partial<RiteBudget>;
  /**
   * Optional executor for install, build, and test re-run steps.
   * When omitted the steps run directly on the host.
   * Provide a sandbox executor (from makeSandboxExecutor) to route
   * all executions through Docker.
   */
  executor?: Executor;
  /**
   * Executor for read-only registry metadata calls (`npm view`). Always runs on the host, never
   * in the sandbox, and never runs repo code. Defaults to a host execa call.
   */
  metadataExecutor?: Executor;
}

/** Final result returned by runRite. */
export interface RiteResult {
  sandboxPath: string;
  stepsPlanned: UpgradeStep[];
  stepsExecuted: StepOutcome[];
  status: 'green' | 'budget-exhausted' | 'nothing-to-do' | 'unsupported' | 'error';
  finalBuildStatus: AutopsyReport['status'];
  durationMs: number;
  errorMessage?: string;
}
