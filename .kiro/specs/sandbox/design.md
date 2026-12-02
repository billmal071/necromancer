# Sandbox – Design

> **Written after the implementation.** Describes the code as it is. See
> `requirements.md` "Known gaps" for where it differs from the intent.

## Module boundary
`src/sandbox/` — TypeScript, depends only on `execa` and the autopsy `Executor` type.
Entry points:
- `buildDockerArgv(options): string[]` (pure)
- `runInSandbox(options, runner?): Promise<SandboxRunResult>`
- `makeSandboxExecutor(image, runner?): Executor`
- `checkDockerAvailable(checker?): Promise<boolean>`

## Key types

```ts
type SandboxPhase = 'install' | 'build' | 'test' | 'upgrade';

interface SandboxLimits {
  memory: string;     // default '512m'
  cpus: number;       // default 1
  pidsLimit: number;  // default 256
  timeoutMs: number;  // default 120_000
}

interface SandboxRunOptions {
  repoPath: string;            // absolute, no '..'
  image: string;
  phase: SandboxPhase;
  limits?: Partial<SandboxLimits>;
  upgradeArgs?: string[];      // required for 'upgrade', must contain --ignore-scripts
}

interface SandboxRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

type DockerRunner = (argv: string[], timeoutMs: number) => Promise<SandboxRunResult>;
type DockerChecker = () => Promise<boolean>;
```

## Module layout

```
src/sandbox/
  runner.ts        — SandboxPhase, buildDockerArgv, defaultDockerRunner, runInSandbox
  executor.ts      — makeSandboxExecutor + inferPhase (Executor adapter)
  docker-check.ts  — defaultDockerChecker (`docker info`), checkDockerAvailable
  index.ts         — re-exports
```

## Docker argv

`buildDockerArgv` validates, then emits, in this order:

```
run --rm
--network=<bridge|none>
--read-only
--tmpfs=/tmp:rw,noexec,nosuid,size=256m
--cap-drop=ALL
--security-opt=no-new-privileges
--user=1001:1001
--pids-limit=<n> --memory=<m> --cpus=<c>
--volume=<repoPath>:/work:rw
--workdir=/work
--env=npm_config_userconfig=/nonexistent/user.npmrc
--env=npm_config_globalconfig=/nonexistent/global.npmrc
--env=CI=true
--env=HOME=/tmp
--env=npm_config_cache=/tmp/.npm
<image>
<phase command...>
```

Validation (throws): relative `repoPath`, `repoPath` containing `..`, upgrade
phase without `upgradeArgs`, upgrade phase whose `upgradeArgs` lack `--ignore-scripts`.

### Phase commands
| Phase | Network | Command |
|---|---|---|
| install | bridge | `sh -c 'if [ -f package-lock.json ] \|\| [ -f npm-shrinkwrap.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts --no-audit --no-fund; fi'` |
| upgrade | bridge | caller-supplied `upgradeArgs` (rite passes `npm install <pkg>@<ver> --save --legacy-peer-deps --ignore-scripts`) |
| build | none | `npm run build` |
| test | none | `npm test` |

The install script is a constant string; no repo-controlled value is
interpolated into it.

## Executor adapter

`makeSandboxExecutor(image, runner)` returns an `Executor` `(cmd, args, cwd, timeout)`.
The `cwd` given at call time becomes the bind-mount source, so the executor can
be built before the clone happens.

`inferPhase(cmd, args)` order:
1. `npm ci` → install
2. `npm install ... --save` → upgrade
3. any of npm/pnpm/yarn with `install` in args → install
4. `tsc` → build
5. `npm` with `run build` → build
6. `npm` with `test` or `run test` → test
7. fallback → build (no network)

Install, build and test ignore the original `args` and run the fixed phase
command above. Only the upgrade phase passes `[cmd, ...args]` through.

The returned `StepResult` has `command = 'docker ' + argv`, the runner's exit
code, and stderr replaced by `Sandbox timed out after <timeout>ms` when
`timedOut` is true.

## Exit-code and timeout handling

`defaultDockerRunner` calls `execa('docker', argv, { timeout, all: true, reject: false })`:
- `timedOut === true` → `exitCode: 124`, `timedOut: true`
- otherwise `exitCode = result.exitCode ?? 1` (a missing code is a failure)
- `defaultDockerRunner` thrown error: `exitCode: 124` if the error is flagged
  `timedOut` or its message contains `timed out` or `ETIMEDOUT`, else `exitCode: 1`;
  `stderr` = error text.

## Fail-closed check

`defaultDockerChecker` runs `docker info` with a 10 s timeout and returns
`exitCode === 0`; any thrown error returns `false`. In `src/cli.ts`, when
`--sandbox` is set, `checkDockerAvailable()` runs before the clone. On `false`
the CLI writes an error to stderr, sets `process.exitCode = 1` and returns.

## CLI wiring

The logic is in `src/cli-core.ts`; `src/cli.ts` is a thin entry point
(`runCli(process.argv)` then sets `process.exitCode`). `runCli(argv, deps)`
returns the exit code and takes injected `CliDeps` (`checkDocker`, `makeExecutor`,
`runAutopsy`, `runRite`, `writeReport`, `mkdir`, `stdout`, `stderr`).

`parseArgs` defaults `sandbox = false` and `sandboxImage = 'node:22-slim'`.
`--sandbox` sets the flag; `--sandbox-image` requires a following value that
does not start with `-`. When the flag is on, `runAutopsy` and `runRite`
each receive `makeSandboxExecutor(sandboxImage)`; otherwise `executor` is
`undefined` and the host executors run.

## Upgrade validation (`src/rite/runner.ts`)

```
VALID_PACKAGE_NAME = /^(?:@[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?\/)?[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/
VALID_SEMVER       = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9._-]+)?(?:\+[a-zA-Z0-9._-]+)?$/
```

`applyUpgrade` returns an error without invoking anything if either fails.
With an executor it calls `executor('npm', upgradeArgs, sandboxPath, timeoutMs)`;
a non-zero exit is an error, and `stderr` containing "timed out" marks a timeout.
Without an executor it calls `execa('npm', upgradeArgs, { cwd, timeout, reject: false })`.
After each upgrade the rite re-runs install, build and test through the same executor.

## npm config isolation and its limit
The two `npm_config_*config` variables point at nonexistent files, so user and
global `.npmrc` files are not read. A `.npmrc` in the repo root (`/work/.npmrc`)
is still read by npm. Not mitigated beyond `--ignore-scripts` and the
network-less build and test phases.

## Host paths (default, not sandboxed)
- `runInstall`: `npm install --legacy-peer-deps`, `pnpm install --frozen-lockfile`,
  `yarn install --frozen-lockfile`. No `--ignore-scripts`.
- `runBuild`: `npm run build`; with no build script, `tsc --noEmit` if
  `tsconfig.json` exists, else a labelled skip with exit 0.
- `runTests`: `npm run test` with `CI=true` in the environment; `undefined` when
  there is no test script.
- All three host executors map the execa result with `resolveExitCode`
  (`src/autopsy/exit-code.ts`): `timedOut` → 124, no exit code → 1, else the code.
  A thrown error maps to 124 if flagged `timedOut`, else 1.

## Executor refusal of non-npm commands
`makeSandboxExecutor` first checks `cmd` against `{npm, tsc}`. Any other
command returns `{ exitCode: 1, stderr: 'Sandbox mode only supports npm
repositories; refusing to run "<cmd>". ...', durationMs: 0 }` and does not call
the Docker runner.

## Host upgrade path
`applyUpgrade` without an executor calls `execa('npm', upgradeArgs, { cwd,
timeout, reject: false, env: { npm_config_userconfig, npm_config_globalconfig } })`
with `/nonexistent/user.npmrc` and `/nonexistent/global.npmrc`. `timedOut` →
`{ timedOut: true }`; non-zero or missing exit code → `{ error }`. In `runRite`,
any `applyError` records a failed `StepOutcome` (install exit 1, stderr = the
error, empty build) and skips the install/build/test re-run for that step.

## Testing approach
- Unit (`runner.test.ts`): flags, phase commands, network policy, input
  validation, `runInSandbox` passthrough and timeout reporting.
- Property (`runner.test.ts`, fast-check): never `--privileged`, never host network,
  only the repo path is bind-mounted, always `--cap-drop=ALL`, `no-new-privileges`,
  non-root user, read-only root, build/test always `--network=none`.
- Unit (`default-runner.test.ts`): timeout and signal-kill are never exit 0; real
  exit codes pass through.
- Unit (`pipeline.sandbox.test.ts`): executor routing, cwd as mount source, image
  selection, hardened flags, timeout in stderr, `checkDockerAvailable` with fakes,
  phase inference, refusal of pnpm/yarn/other commands.
- Unit and property (`src/rite/upgrade.security.test.ts`): `--ignore-scripts` on
  host and sandbox paths, host `execa` not called in sandbox mode, malicious
  package names and versions rejected, upgrade argv has isolation env vars,
  bridge network, hardened flags, and `buildDockerArgv` upgrade validation.
- Unit (`src/autopsy/exit-code.test.ts` and the host-path blocks in `install.test.ts`,
  `build.test.ts`, `test-runner.test.ts`): timeout → 124, no exit code → 1, never 0.
- Unit (`src/rite/upgrade.host.test.ts`): host upgrade sets two different npm config
  paths, keeps `--ignore-scripts`, and reports non-zero exit, missing exit code and
  timeouts as failures without re-running install.
- Unit (`src/cli.test.ts`): argument parsing, `--sandbox` off by default, executor
  passed only with `--sandbox`, exit 1 with the Docker-missing message and nothing
  run when Docker is unavailable.
- Not covered: a real Docker run (GAP-9).
