/**
 * src/sandbox/runner.ts
 *
 * Builds Docker argv for running a single phase (install | build | test) of an
 * untrusted target repo inside a locked-down container, then executes it via an
 * injectable runner port so unit tests can swap in a fake without spawning real
 * Docker processes.
 *
 * Security posture enforced by the argv builder:
 *  - --network none  (build / test phases; install may reach npm registry)
 *  - --read-only root filesystem + tmpfs at /tmp
 *  - --cap-drop ALL
 *  - --security-opt no-new-privileges
 *  - Non-root user (--user 1001:1001)
 *  - --pids-limit
 *  - --memory and --cpus resource caps
 *  - Hard wall-clock timeout passed through to the runner
 *  - Repo mounted read-write only at /work (single controlled bind-mount)
 */

import { execa } from 'execa';
import { isValidPackageName } from '../rite/package-name.js';
import { isValidSpec } from '../rite/tiers.js';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** The lifecycle phases that can be run inside the container. */
export type SandboxPhase = 'install' | 'build' | 'test' | 'upgrade';

/** Resource and security limits for the container. */
export interface SandboxLimits {
  /** Maximum memory the container may use, e.g. "512m". Default "2g". */
  memory: string;
  /** CPU quota as a fractional core count. Default 1. */
  cpus: number;
  /** Maximum number of PIDs inside the container. Default 256. */
  pidsLimit: number;
  /** Hard wall-clock timeout in milliseconds before the runner kills the container. Default 120_000. */
  timeoutMs: number;
}

/** Options for a single sandboxed execution. */
export interface SandboxRunOptions {
  /** Absolute path to the cloned repo on the host. Must be an absolute path. */
  repoPath: string;
  /** Docker image to use, e.g. "node:22-slim". */
  image: string;
  /** Phase to run. Determines the command and whether --network none applies. */
  phase: SandboxPhase;
  /** Resource and security limits. Merged with defaults. */
  limits?: Partial<SandboxLimits>;
  /**
   * Full npm argv to run inside the container for the 'upgrade' phase.
   * Required when phase === 'upgrade'. Must be one of the forms accepted by validateUpgradeArgs:
   *   ['npm', 'install', '<name>@<spec>', '--save'|'--save-dev', ['--legacy-peer-deps',] '--ignore-scripts']
   *   ['npm', 'uninstall', '<name>', '--ignore-scripts']
   */
  upgradeArgs?: string[];
  /**
   * Package manager of the target repo. Only changes the command of the 'install'
   * phase; no Docker flag depends on it. Default 'npm'.
   */
  packageManager?: SandboxPackageManager;
}

/** Package managers the sandbox install phase knows how to run. pnpm is deliberately absent. */
export type SandboxPackageManager = 'npm' | 'yarn';

/** Result returned by the runner after the container exits. */
export interface SandboxRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

/**
 * Injectable runner port.
 *
 * The default implementation calls `docker run` via execa.
 * Tests inject a fake that records the argv and returns synthetic results.
 */
export type DockerRunner = (argv: string[], timeoutMs: number) => Promise<SandboxRunResult>;

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_LIMITS: SandboxLimits = {
  memory: '2g',
  cpus: 1,
  pidsLimit: 256,
  timeoutMs: 120_000,
};

// ---------------------------------------------------------------------------
// Yarn classic install script (fixed string, no interpolated input)
// ---------------------------------------------------------------------------

/**
 * Install phase for yarn classic repos. /tmp is noexec, so yarn is installed there and run
 * through `node` (node only reads the file). After a successful install, yarn is copied into
 * the repo's node_modules and a launcher is written to node_modules/.bin/yarn, so the build and
 * test containers (no network, fresh /tmp) can still resolve `yarn` from `npm run`.
 * `rm -f` before the launcher write avoids writing through a symlink when the repo itself
 * depends on the yarn package. Scripts are disabled on every yarn and npm call.
 */
const YARN_CLI = 'node /tmp/y/node_modules/yarn/bin/yarn.js';
export const YARN_INSTALL_SCRIPT = [
  'npm install --prefix /tmp/y --ignore-scripts --no-audit --no-fund yarn@1.22.22',
  `(${YARN_CLI} install --ignore-scripts --frozen-lockfile || ${YARN_CLI} install --ignore-scripts || ${YARN_CLI} install --ignore-scripts --ignore-engines)`,
  'mkdir -p node_modules/.bin',
  'rm -rf node_modules/.yarn-cli',
  'cp -R /tmp/y/node_modules/yarn node_modules/.yarn-cli',
  'rm -f node_modules/.bin/yarn',
  `printf '%s\\n' '#!/usr/bin/env node' 'require("/work/node_modules/.yarn-cli/bin/yarn.js");' > node_modules/.bin/yarn`,
  'chmod 755 node_modules/.bin/yarn',
].join(' && ');

// ---------------------------------------------------------------------------
// Upgrade argv validation (pure)
// ---------------------------------------------------------------------------

/**
 * Check the argv of an 'upgrade' phase command. Accepted forms, and nothing else:
 *
 *   npm install <name>@<spec> --save|--save-dev [--legacy-peer-deps] --ignore-scripts
 *   npm uninstall <name> --ignore-scripts
 *
 * `--legacy-peer-deps` is the existing version-upgrade form and stays accepted. <name> must pass
 * the strict package-name check and <spec> the strict range/semver check. Returns an error
 * string, or undefined when the argv is accepted.
 */
export function validateUpgradeArgs(args: readonly string[]): string | undefined {
  if (args[0] !== 'npm') return `command must be npm, got ${JSON.stringify(args[0])}`;

  if (args[1] === 'uninstall') {
    const okForm =
      (args.length === 4 && args[3] === '--ignore-scripts') ||
      (args.length === 5 && args[3] === '--legacy-peer-deps' && args[4] === '--ignore-scripts');
    if (!okForm) {
      return 'uninstall must be: npm uninstall <name> [--legacy-peer-deps] --ignore-scripts';
    }
    return isValidPackageName(args[2]) ? undefined : `invalid package name ${JSON.stringify(args[2])}`;
  }

  if (args[1] === 'install') {
    const target = args[2];
    const flag = args[3];
    const rest = args.slice(4);
    const tailOk =
      (rest.length === 1 && rest[0] === '--ignore-scripts') ||
      (rest.length === 2 && rest[0] === '--legacy-peer-deps' && rest[1] === '--ignore-scripts');
    if (typeof target !== 'string' || (flag !== '--save' && flag !== '--save-dev') || !tailOk) {
      return 'install must be: npm install <name>@<spec> <--save|--save-dev> [--legacy-peer-deps] --ignore-scripts';
    }
    const at = target.lastIndexOf('@');
    if (at <= 0) return `install target must be <name>@<spec>, got ${JSON.stringify(target)}`;
    const name = target.slice(0, at);
    const spec = target.slice(at + 1);
    if (!isValidPackageName(name)) return `invalid package name ${JSON.stringify(name)}`;
    if (!isValidSpec(spec)) return `invalid version spec ${JSON.stringify(spec)}`;
    return undefined;
  }

  return `unsupported npm subcommand ${JSON.stringify(args[1])}`;
}

// ---------------------------------------------------------------------------
// Argv builder (pure function – the testable core)
// ---------------------------------------------------------------------------

/**
 * Build the full `docker run` argv for the given phase and options.
 *
 * This function is pure: it never touches the filesystem or spawns processes.
 * It is exported so property-based tests can exercise it directly.
 */
export function buildDockerArgv(options: SandboxRunOptions): string[] {
  const limits: SandboxLimits = { ...DEFAULT_LIMITS, ...options.limits };

  // Validate repoPath is absolute and does not contain suspicious sequences.
  if (!options.repoPath.startsWith('/')) {
    throw new Error(`repoPath must be absolute, got: ${options.repoPath}`);
  }
  if (options.repoPath.includes('..')) {
    throw new Error(`repoPath must not contain '..', got: ${options.repoPath}`);
  }

  if (options.phase === 'upgrade') {
    if (!options.upgradeArgs || options.upgradeArgs.length === 0) {
      throw new Error(`upgradeArgs must be provided for phase 'upgrade'`);
    }
    // Verify --ignore-scripts is present in the caller-supplied args
    if (!options.upgradeArgs.includes('--ignore-scripts')) {
      throw new Error(`upgradeArgs must contain --ignore-scripts`);
    }
    // Positional check of the whole argv. Anything outside the accepted forms is refused.
    const argError = validateUpgradeArgs(options.upgradeArgs);
    if (argError !== undefined) {
      throw new Error(`upgradeArgs refused: ${argError}`);
    }
  }

  // Phase-specific command.
  const phaseCommand = phaseToCommand(
    options.phase,
    options.upgradeArgs,
    options.packageManager ?? 'npm',
  );

  // Network: install and upgrade need the registry; build and test must be isolated.
  const networkFlag =
    options.phase === 'install' || options.phase === 'upgrade' ? 'bridge' : 'none';

  const argv: string[] = [
    'run',
    '--rm',

    // ---- Network ----
    `--network=${networkFlag}`,

    // ---- Filesystem security ----
    '--read-only',
    // noexec while the container has network (install, upgrade). Build and test have no network,
    // and coverage tools such as nyc re-exec node from /tmp, so exec is allowed there. The repo's
    // own code already runs from the /work mount, so this adds no new ability, and nosuid stays.
    options.phase === 'build' || options.phase === 'test'
      ? '--tmpfs=/tmp:rw,exec,nosuid,size=256m'
      : '--tmpfs=/tmp:rw,noexec,nosuid,size=256m',

    // ---- Capability / privilege hardening ----
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',

    // ---- Non-root user ----
    '--user=1001:1001',

    // ---- Resource limits ----
    `--pids-limit=${limits.pidsLimit}`,
    `--memory=${limits.memory}`,
    `--cpus=${limits.cpus}`,

    // ---- Repo mount (read-write, only at /work) ----
    `--volume=${options.repoPath}:/work:rw`,
    '--workdir=/work',
  ];

  // ---- npm config isolation (all phases) ----
  // Ignores user-level and global npm config inside the container. NOTE: this
  // does NOT stop npm reading a project-level .npmrc at /work/.npmrc, which
  // can still change the registry; --ignore-scripts, the dropped capabilities
  // and the network-less build/test phases are the mitigations for that.
  argv.push('--env=npm_config_userconfig=/nonexistent/user.npmrc');
  argv.push('--env=npm_config_globalconfig=/nonexistent/global.npmrc');
  // The root filesystem is read-only and the user is non-root, so npm needs a writable home and
  // cache. /tmp is a size-limited tmpfs that disappears with the container.
  argv.push('--env=CI=true');
  argv.push('--env=HOME=/tmp');
  argv.push('--env=npm_config_cache=/tmp/.npm');

  // ---- Image and command ----
  argv.push(options.image);
  argv.push(...phaseCommand);

  return argv;
}

/**
 * Map a SandboxPhase to the shell command tokens that run inside the container.
 *
 * install: npm ci --ignore-scripts when a lockfile exists, else npm install --ignore-scripts
 *          (network is allowed but scripts are blocked)
 * build:   npm run build
 * test:    npm test (CI=true is set in the container environment)
 * upgrade: caller-supplied npm install argv (must include --ignore-scripts)
 */
function phaseToCommand(
  phase: SandboxPhase,
  upgradeArgs: string[] | undefined,
  packageManager: SandboxPackageManager,
): string[] {
  switch (phase) {
    case 'install':
      if (packageManager === 'yarn') return ['sh', '-c', YARN_INSTALL_SCRIPT];
      // Old repos often have no lockfile, and `npm ci` refuses to run without one. The script is a
      // fixed string with no interpolated input; scripts stay disabled on both paths.
      return [
        'sh',
        '-c',
        'if [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then npm ci --ignore-scripts || npm install --ignore-scripts --no-audit --no-fund || npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund; else npm install --ignore-scripts --no-audit --no-fund || npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund; fi',
      ];
    case 'build':
      return ['npm', 'run', 'build'];
    case 'test':
      return ['npm', 'test'];
    case 'upgrade':
      // upgradeArgs already validated in buildDockerArgv
      return upgradeArgs!;
  }
}

// ---------------------------------------------------------------------------
// Default runner (real Docker via execa)
// ---------------------------------------------------------------------------

/**
 * Default DockerRunner implementation using execa.
 * Exported so callers can reference the type, but tests should inject their own.
 */
export const defaultDockerRunner: DockerRunner = async (
  argv: string[],
  timeoutMs: number,
): Promise<SandboxRunResult> => {
  const start = Date.now();
  try {
    const result = await execa('docker', argv, {
      timeout: timeoutMs,
      all: true,
      reject: false,
    });
    // With reject:false a timed-out or signal-killed run has no exit code. Never turn that into
    // success: a missing code is a failure, and a timeout is reported as one (124, like timeout(1)).
    const timedOut = result.timedOut === true;
    return {
      exitCode: timedOut ? 124 : (result.exitCode ?? 1),
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      durationMs: Date.now() - start,
      timedOut,
    };
  } catch (err: unknown) {
    const msg = String(err);
    const timedOut =
      (err as { timedOut?: unknown } | null)?.timedOut === true ||
      msg.includes('timed out') ||
      msg.includes('ETIMEDOUT');
    return {
      exitCode: timedOut ? 124 : 1,
      stdout: '',
      stderr: msg,
      durationMs: Date.now() - start,
      timedOut,
    };
  }
};

// ---------------------------------------------------------------------------
// High-level entry point
// ---------------------------------------------------------------------------

/**
 * Run a single phase of the target repo inside a Docker sandbox.
 *
 * @param options  What to run and where.
 * @param runner   Injectable runner; defaults to real Docker via execa.
 */
export async function runInSandbox(
  options: SandboxRunOptions,
  runner: DockerRunner = defaultDockerRunner,
): Promise<SandboxRunResult> {
  const limits: SandboxLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const argv = buildDockerArgv(options);
  return runner(argv, limits.timeoutMs);
}
