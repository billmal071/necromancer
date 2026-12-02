import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import type { Executor, StepResult } from './types.js';
import { resolveExitCode, exitCodeFromError } from './exit-code.js';

/**
 * Default host executor — calls execa directly.
 */
const hostExecutor: Executor = async (
  cmd: string,
  args: string[],
  cwd: string,
  timeout: number,
): Promise<StepResult> => {
  const command = `${cmd} ${args.join(' ')}`;
  const start = Date.now();
  try {
    const result = await execa(cmd, args, {
      cwd,
      timeout,
      all: true,
      reject: false,
    });
    return {
      command,
      exitCode: resolveExitCode(result),
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      command,
      exitCode: exitCodeFromError(err),
      stdout: '',
      stderr: String(err),
      durationMs: Date.now() - start,
    };
  }
};

/**
 * Run the build step. With no build script it runs `tsc --noEmit` when a tsconfig.json exists, and
 * otherwise reports a labelled skip. Never throws.
 *
 * @param sandboxPath  Absolute path to the cloned repo.
 * @param buildScript  Name of the build script (from package.json scripts), if any.
 * @param executor     Optional injectable executor. Defaults to running on the host.
 */
export async function runBuild(
  sandboxPath: string,
  buildScript?: string,
  executor: Executor = hostExecutor,
): Promise<StepResult> {
  if (buildScript != null && buildScript.length > 0) {
    return executor('npm', ['run', 'build'], sandboxPath, 120_000);
  }
  // Plain JavaScript with no build script and no TypeScript config has no build step to fail.
  // Report that as a labelled skip instead of a failure that would mark a healthy library dead.
  if (!existsSync(join(sandboxPath, 'tsconfig.json'))) {
    return {
      command: 'skipped: no build script and no tsconfig.json',
      exitCode: 0,
      stdout: '',
      stderr: '',
      durationMs: 0,
    };
  }
  // Fallback: tsc --noEmit
  return executor('tsc', ['--noEmit'], sandboxPath, 120_000);
}
