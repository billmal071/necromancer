export type Severity = 'critical' | 'high' | 'moderate' | 'low' | 'none';

/**
 * Injectable process-execution port used by install, build, and test steps.
 *
 * The default implementation calls execa on the host.  When --sandbox is
 * active the pipeline substitutes a sandbox executor that routes execution
 * through `docker run` with hardened flags.
 *
 * @param cmd     The executable to run.
 * @param args    Arguments for the executable.
 * @param cwd     Working directory (the cloned repo path).
 * @param timeout Wall-clock timeout in milliseconds.
 */
export type Executor = (
  cmd: string,
  args: string[],
  cwd: string,
  timeout: number,
) => Promise<StepResult>;

export interface DependencyIssue {
  name: string;
  pinned: string;
  latest: string;
  deprecated: boolean;
  advisory?: { id: string; severity: Severity; title: string };
}

export interface StepResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'unknown';

export interface AutopsyReport {
  repoUrl: string;
  clonedAt: string; // ISO-8601
  nodeVersion: string;
  packageManager: PackageManager;
  install: StepResult;
  build: StepResult;
  test?: StepResult;
  dependencyIssues: DependencyIssue[];
  lastCommit: { sha: string; date: string };
  repoAgeMonths: number;
  status: 'green' | 'install-failed' | 'build-failed' | 'test-failed' | 'unsupported';
  sandboxPath: string;
}
