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
      env: {
        ...process.env,
        CI: 'true',
      },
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
 * Run the test step. Returns undefined if no test script. Never throws.
 *
 * @param sandboxPath  Absolute path to the cloned repo.
 * @param testScript   Name of the test script (from package.json scripts), if any.
 * @param executor     Optional injectable executor. Defaults to running on the host.
 */
export async function runTests(
  sandboxPath: string,
  testScript?: string,
  executor: Executor = hostExecutor,
): Promise<StepResult | undefined> {
  if (testScript == null || testScript.length === 0) {
    return undefined;
  }
  // No extra flags: `--ci` is Jest-only and breaks mocha, tape and others. The sandbox sets CI=true.
  return executor('npm', ['run', 'test'], sandboxPath, 120_000);
}
