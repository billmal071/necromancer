/**
 * src/sandbox/executor.ts
 *
 * Adapts the sandbox DockerRunner into the Executor interface expected by
 * runInstall / runBuild / runTests.
 *
 * Each call to the returned Executor maps the (cmd, args, cwd, timeout) tuple
 * to a SandboxPhase, builds the docker argv via buildDockerArgv, and delegates
 * to the DockerRunner.
 *
 * The `cwd` argument passed by each step (the actual cloned repo path) is used
 * as the Docker bind-mount source (`--volume=<cwd>:/work:rw`), so the executor
 * works correctly even when it is constructed before the repo is cloned (as in
 * the autopsy pipeline).
 */

import type { Executor, StepResult } from '../autopsy/types.js';
import { buildDockerArgv, defaultDockerRunner } from './runner.js';
import type { DockerRunner, SandboxPhase } from './runner.js';

/** Commands the sandbox executor will run. Anything else is refused (fail closed). */
const SUPPORTED_COMMANDS: ReadonlySet<string> = new Set(['npm', 'tsc']);

/**
 * Derive the SandboxPhase from the command tokens.
 *
 * Rules:
 *  - Any call with cmd='npm' and first arg='ci'  → install
 *  - Any call with cmd='npm' or 'pnpm' or 'yarn' and args[0]='install' and
 *    args include '--save' (i.e. a package-upgrade call) → upgrade
 *  - Any call with cmd='npm' or 'pnpm' or 'yarn' and args include 'install' → install
 *  - Any call with cmd='npm' and args include 'run' and 'build', or cmd='tsc' → build
 *  - Any call with cmd='npm' and args include 'run' and 'test', or args include 'test' → test
 *  - Fallback → build (conservative: build drops network rather than opening it)
 */
function inferPhase(cmd: string, args: string[]): SandboxPhase {
  if (cmd === 'npm' && args[0] === 'ci') return 'install';
  // Package changes (npm install <pkg> --save|--save-dev ..., npm uninstall <pkg> ...) are upgrades.
  // buildDockerArgv then checks the whole argv positionally and refuses anything else.
  if (cmd === 'npm' && args[0] === 'uninstall') return 'upgrade';
  if (
    cmd === 'npm' &&
    args[0] === 'install' &&
    (args.includes('--save') || args.includes('--save-dev'))
  ) {
    return 'upgrade';
  }
  if (
    (cmd === 'npm' || cmd === 'pnpm' || cmd === 'yarn') &&
    args.includes('install')
  ) {
    return 'install';
  }
  if (cmd === 'tsc') return 'build';
  if (cmd === 'npm' && args.includes('run') && args.includes('build')) return 'build';
  if (
    cmd === 'npm' &&
    (args.includes('test') || (args.includes('run') && args.includes('test')))
  ) {
    return 'test';
  }
  return 'build';
}

/**
 * Build a sandbox Executor for a specific Docker image.
 *
 * The returned Executor routes all process executions through Docker.
 * It uses the `cwd` argument it receives at call time as the Docker
 * bind-mount source, so it works correctly when constructed before the
 * target repository has been cloned (e.g. in runAutopsy).
 *
 * @param image    Docker image to use, e.g. "node:22-slim".
 * @param runner   Injectable DockerRunner; defaults to real Docker via execa.
 */
export function makeSandboxExecutor(
  image: string,
  runner: DockerRunner = defaultDockerRunner,
): Executor {
  return async (
    cmd: string,
    args: string[],
    cwd: string,  // actual repo path at call time — used as Docker bind-mount source
    timeout: number,
  ): Promise<StepResult> => {
    // Fail closed: the sandbox only knows how to run npm (and tsc, which maps to the build
    // phase). Never run plain npm in place of pnpm or yarn; refuse with a clear error and
    // do not start a container.
    // The one exception is `yarn install` (yarn classic), which maps to the install phase.
    // Every other yarn subcommand is refused so nothing else can run.
    const isYarnInstall = cmd === 'yarn' && args[0] === 'install';
    if (!SUPPORTED_COMMANDS.has(cmd) && !isYarnInstall) {
      return {
        command: [cmd, ...args].join(' '),
        exitCode: 1,
        stdout: '',
        stderr:
          `Sandbox mode only supports npm repositories (and "yarn install" for yarn classic); refusing to run "${cmd}". ` +
          'Run without --sandbox to use the host (which executes repo code on this machine), ' +
          'or use a repository that installs with npm.',
        durationMs: 0,
      };
    }
    const phase = isYarnInstall ? 'install' : inferPhase(cmd, args);
    let argv: string[];
    try {
      argv = buildDockerArgv({
        repoPath: cwd,
        image,
        phase,
        packageManager: isYarnInstall ? 'yarn' : 'npm',
        // For the upgrade phase, pass the actual command tokens so they run inside
        // the container unchanged. buildDockerArgv validates the whole argv.
        upgradeArgs: phase === 'upgrade' ? [cmd, ...args] : undefined,
      });
    } catch (err: unknown) {
      // Fail closed: an argv outside the accepted forms never reaches Docker.
      return {
        command: [cmd, ...args].join(' '),
        exitCode: 1,
        stdout: '',
        stderr: `Sandbox refused to run this command: ${err instanceof Error ? err.message : String(err)}`,
        durationMs: 0,
      };
    }
    const sandboxResult = await runner(argv, timeout);

    return {
      command: ['docker', ...argv].join(' '),
      exitCode: sandboxResult.exitCode,
      stdout: sandboxResult.stdout,
      stderr: sandboxResult.timedOut
        ? `Sandbox timed out after ${timeout}ms`
        : sandboxResult.stderr,
      durationMs: sandboxResult.durationMs,
    };
  };
}
