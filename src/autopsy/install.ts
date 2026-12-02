import { execa } from 'execa';
import type { Executor, PackageManager, StepResult } from './types.js';
import { resolveExitCode, exitCodeFromError } from './exit-code.js';

function pmInstallCommand(pm: PackageManager): [string, string[]] {
  switch (pm) {
    case 'pnpm':
      return ['pnpm', ['install', '--frozen-lockfile']];
    case 'yarn':
      return ['yarn', ['install', '--frozen-lockfile']];
    case 'npm':
    default:
      return ['npm', ['install', '--legacy-peer-deps']];
  }
}

/**
 * Default host executor — calls execa directly.
 * Kept module-private; callers inject their own via the executor param.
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
 * Run the package manager install step. Never throws.
 *
 * @param sandboxPath  Absolute path to the cloned repo.
 * @param pm           Package manager detected from the repo.
 * @param executor     Optional injectable executor. Defaults to running on the host.
 */
export async function runInstall(
  sandboxPath: string,
  pm: PackageManager,
  executor: Executor = hostExecutor,
): Promise<StepResult> {
  const [cmd, args] = pmInstallCommand(pm);
  return executor(cmd, args, sandboxPath, 300_000);
}
