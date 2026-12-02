# Sandbox – Requirements

> **Written after the implementation.** This spec documents the sandbox feature
> as it exists in `src/sandbox/`, `src/rite/runner.ts`, `src/autopsy/{install,build,test-runner}.ts`
> and `src/cli.ts`. It was not used to drive the build. Where the code falls
> short of the intent, the gap is listed under "Known gaps" instead of being
> described as a requirement that is met.

## Purpose
Let a user run the untrusted parts of the pipeline (install, build, test, and
dependency upgrades) of a target repository inside a locked-down Docker
container instead of on the host.

## Functional requirements

### FR-1 Opt-in flag
- Sandboxing is enabled only by `--sandbox`. It is **off by default**.
- `--sandbox-image IMAGE` selects the image; default `node:22-slim`.
- Without `--sandbox`, install, build and test run on the host through the
  default host executors.

### FR-2 Fail closed without Docker
- When `--sandbox` is set, the CLI runs `docker info` (10 s timeout) before the
  autopsy starts. Exit 0 means Docker is available; any other exit code, a
  missing binary, a stopped daemon or a permission error means unavailable.
- If Docker is unavailable the CLI prints an error, sets exit code 1 and stops
  before cloning or running anything. It never falls back to the host.

### FR-3 Container flags (every phase)
Each phase runs `docker run --rm` with:
- `--read-only` root filesystem and `--tmpfs=/tmp:rw,noexec,nosuid,size=256m`
- `--cap-drop=ALL`
- `--security-opt=no-new-privileges`
- `--user=1001:1001`
- `--pids-limit=256`, `--memory=512m`, `--cpus=1` (defaults; overridable through limits)
- `--volume=<repoPath>:/work:rw` and `--workdir=/work`; this is the only bind mount
- `repoPath` must be absolute and must not contain `..`; otherwise the argv builder throws
- Never `--privileged`, never `--network=host`

### FR-4 Per-phase network rules
| Phase | Network |
|---|---|
| install | `--network=bridge` (registry access) |
| upgrade | `--network=bridge` (registry access) |
| build | `--network=none` |
| test | `--network=none` |

### FR-5 Install phase
- Command: `sh -c` with a fixed string (no interpolated input):
  `npm ci --ignore-scripts` if `package-lock.json` or `npm-shrinkwrap.json`
  exists, otherwise `npm install --ignore-scripts --no-audit --no-fund`.
- Lifecycle scripts are disabled on both paths.
- In sandbox mode the install command is chosen by this script, not by the
  package manager detected by the autopsy. The sandbox executor only runs `npm`
  (and `tsc`, which maps to the build phase). Any other command, including
  `pnpm` and `yarn`, is refused: the executor returns exit code 1 and stderr
  `Sandbox mode only supports npm repositories; refusing to run "<cmd>". ...`
  and starts no container. It never runs npm in place of another package manager.

### FR-6 Build and test phases
- Build: `npm run build`. Test: `npm test`.
- The container environment sets `CI=true`. No `--ci` flag is passed to the
  test command (`--ci` is Jest-only and breaks mocha, tape and others).
- On the host, `runTests` also sets `CI=true` and passes no `--ci`.

### FR-7 Upgrade phase
- `applyUpgrade` (rite runner) validates before building any argv:
  - package name against npm naming rules (lowercase, optional `@scope/`, cannot
    start with `-`, no shell metacharacters)
  - version against strict semver (`major.minor.patch`, optional pre-release and
    build metadata)
- On invalid input it returns an error and runs nothing.
- Argv: `npm install <pkg>@<version> --save --legacy-peer-deps --ignore-scripts`.
- `buildDockerArgv` for the upgrade phase additionally requires non-empty
  `upgradeArgs` containing `--ignore-scripts`, and throws otherwise.
- In sandbox mode the upgrade runs through the executor (inside Docker). On the
  host path it runs `npm` with the same argv through `execa`, with
  `npm_config_userconfig=/nonexistent/user.npmrc` and
  `npm_config_globalconfig=/nonexistent/global.npmrc` in the child environment
  (two different paths; npm rejects the same path twice).
- On both paths a non-zero exit, a missing exit code or a timeout is an error.
  A timeout sets `timedOut` on the step. The rite then records the step as failed
  and does not re-run install, build or test for it.

### FR-8 npm config isolation
- Every container sets `npm_config_userconfig=/nonexistent/user.npmrc` and
  `npm_config_globalconfig=/nonexistent/global.npmrc`, plus `HOME=/tmp` and
  `npm_config_cache=/tmp/.npm` (the root filesystem is read-only).
- **Known limit:** npm still reads a project-level `.npmrc` at `/work/.npmrc`,
  which can change the registry. Mitigations are `--ignore-scripts`, dropped
  capabilities, and no network in build and test. This is not fixed.

### FR-9 Timeouts and exit codes
- A container run that exceeds its timeout is reported with `timedOut: true` and
  exit code **124**, never 0.
- A run with no exit code (killed by signal) is reported as exit code 1.
- A thrown error from the runner is reported as exit code 124 when it is a
  timeout (error flagged `timedOut`, or message containing `timed out` or
  `ETIMEDOUT`), and exit code 1 otherwise.
- The sandbox executor reports timeouts to callers as non-zero exit plus stderr
  `Sandbox timed out after <ms>ms`.
- The host executors (`runInstall`, `runBuild`, `runTests`) use the same rule
  (`src/autopsy/exit-code.ts`): `timedOut` → 124, no exit code → 1, never 0.

### FR-10 Output contract
- The executor returns the same `StepResult` shape as the host executors so
  autopsy and rite code is unchanged. `command` holds the full `docker` argv.

## Non-functional requirements
- The argv builder is a pure function, exported for direct testing.
- The Docker runner and the Docker availability checker are injectable so tests
  never spawn Docker.
- Default per-run limit is 120 s in the runner; the executor passes the
  per-step timeout it is given (install 300 s, build/test 120 s, upgrade
  `budget.stepTimeoutMs`).

## Known gaps
Status of each gap listed when this spec was first written. "Fixed" means the
code change and its tests exist; I could not run the test suite in the session
that made them (no shell access), so run `npm test` and `npx tsc --noEmit`
before relying on this.

- GAP-1 **Fixed.** Host executors in `install.ts`, `build.ts`, `test-runner.ts`
  used `exitCode ?? 0`. They now use `resolveExitCode`: timeout → 124, no exit
  code → 1. Tests: `exit-code.test.ts`, and the "missing exit code and timeout"
  blocks in `install.test.ts`, `build.test.ts`, `test-runner.test.ts`.
- GAP-2 **Fixed.** The host branch of `applyUpgrade` now checks `timedOut` and
  the exit code and reports errors. Tests: `src/rite/upgrade.host.test.ts`.
- GAP-3 **Fixed.** The host branch of `applyUpgrade` now sets
  `npm_config_userconfig` and `npm_config_globalconfig` to two different
  nonexistent paths. Test: `upgrade.host.test.ts`. A project-level `.npmrc` is
  still read by npm (see FR-8); that limit is unchanged.
- GAP-4 **Fixed as fail-closed, not as support.** The sandbox executor refuses
  pnpm, yarn and any other command except `npm` and `tsc`. pnpm and yarn
  repositories cannot be installed in sandbox mode; they fail with a clear
  message. Tests: `pipeline.sandbox.test.ts`. Remaining caveat: a rite upgrade on
  such a repo is issued as `npm install` and would run in the container before
  the following install is refused; the autopsy install already failed first,
  so the report shows `install-failed`.
- GAP-5 **Fixed.** `defaultDockerRunner` returns 124 for a thrown timeout too.
  Tests: `default-runner.test.ts` ("timeout is exactly 124").
- GAP-6 **Open.** The rite runner still detects an upgrade timeout in sandbox
  mode by matching the text "timed out" in stderr (the executor writes that text
  when the runner reports `timedOut`). Not changed because `StepResult` has no
  `timedOut` field and changing the shared type was out of scope. Reason it is
  tolerable: the executor controls that text; the exit code (124) is also non-zero.
- GAP-7 **Open.** Clone, stack detection, dependency audit and commit metadata
  are not routed through the sandbox in the code reviewed. Only install, build,
  test and upgrade are. Not changed: it needs a design decision on running
  `git` and `npm audit`/`npm outdated` in the container.
- GAP-8 **Fixed.** CLI logic moved to `src/cli-core.ts` (`src/cli.ts` is a thin
  entry point) so it can take injected fakes. Tests: `src/cli.test.ts`.
- GAP-9 **Open.** No recorded `--sandbox` run against a real public repository.
  It needs Docker and network access, which the session that made these changes
  did not have. Required by `.kiro/steering/security.md` before calling the
  sandbox work verified.

## Constraints (from steering)
- `.kiro/steering/product.md`: work only in a temp copy, no secrets in logs.
- `.kiro/steering/security.md`: rules for every future change to this feature.
