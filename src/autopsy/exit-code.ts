/**
 * Exit code used when a child process is killed because it ran too long.
 * Same value as timeout(1) and the sandbox runner.
 */
export const TIMEOUT_EXIT_CODE = 124;

/**
 * Turn an execa result into a numeric exit code without ever inventing success.
 *
 *  - timedOut === true        → 124
 *  - exitCode is a number     → that number
 *  - no exit code (signal kill, spawn failure) → 1
 *
 * A missing exit code is a failure, never 0 (see .kiro/steering/security.md).
 */
export function resolveExitCode(result: { exitCode?: number | undefined; timedOut?: boolean | undefined }): number {
  if (result.timedOut === true) return TIMEOUT_EXIT_CODE;
  if (typeof result.exitCode === 'number') return result.exitCode;
  return 1;
}

/** Same rule for an error thrown by execa: a timeout is 124, anything else is 1. */
export function exitCodeFromError(err: unknown): number {
  const timedOut = (err as { timedOut?: unknown } | null)?.timedOut === true;
  return timedOut ? TIMEOUT_EXIT_CODE : 1;
}
