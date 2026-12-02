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

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** The lifecycle phases that can be run inside the container. */
export type SandboxPhase = 'install' | 'build' | 'test' | 'upgrade';

/** Resource and security limits for the container. */
export interface SandboxLimits {
  /** Maximum memory the container may use, e.g. "512m". Default "512m". */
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
   * Required when phase === 'upgrade'. Must already include --ignore-scripts.
   * Example: ['npm', 'install', 'lodash@4.17.21', '--save', '--legacy-peer-deps', '--ignore-scripts']
   */
  upgradeArgs?: string[];
}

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
  memory: '512m',
  cpus: 1,
  pidsLimit: 256,
  timeoutMs: 120_000,
};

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
  }

  // Phase-specific command.
  const phaseCommand = phaseToCommand(options.phase, options.upgradeArgs);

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
    '--tmpfs=/tmp:rw,noexec,nosuid,size=256m',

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
function phaseToCommand(phase: SandboxPhase, upgradeArgs?: string[]): string[] {
  switch (phase) {
    case 'install':
      // Old repos often have no lockfile, and `npm ci` refuses to run without one. The script is a
      // fixed string with no interpolated input; scripts stay disabled on both paths.
      return [
        'sh',
        '-c',
        'if [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts --no-audit --no-fund; fi',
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
