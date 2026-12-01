import { execa } from 'execa';
import type { Executor, StepResult } from './types.js';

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
      exitCode: result.exitCode ?? 0,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      command,
      exitCode: 1,
      stdout: '',
      stderr: String(err),
      durationMs: Date.now() - start,
    };
  }
};

/**
 * Run the build step. Falls back to `tsc --noEmit` if no build script. Never throws.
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
  // Fallback: tsc --noEmit
  return executor('tsc', ['--noEmit'], sandboxPath, 120_000);
}
