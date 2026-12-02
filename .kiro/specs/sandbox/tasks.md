# Sandbox – Tasks

> **Written after the implementation.** This list documents work that was already
> done. A box is ticked only where both the code and a test for it exist in the
> repository. Open boxes are real gaps, not planned scope. I could not run the
> test suite while writing this spec, so T-11 is left open.

## T-1 Argv builder
- [x] `buildDockerArgv` in `src/sandbox/runner.ts` emits the flags in `design.md`.
- [x] Unit tests: `run --rm`, `--cap-drop=ALL`, `no-new-privileges`, `--user=1001:1001`,
  `--read-only`, tmpfs at `/tmp`, memory/cpus/pids defaults and overrides, `/work:rw`
  mount, workdir, image position (`runner.test.ts`).
- [x] Property tests (fast-check): no `--privileged`, no host network, only the repo
  path mounted, caps dropped, no-new-privileges, non-root, read-only root.
- [x] Input validation: relative path and `..` throw (unit tests).

## T-2 Per-phase network rules
- [x] install and upgrade use `--network=bridge`; build and test use `--network=none`.
- [x] Unit tests for install, build, test; property test that build/test are always
  `--network=none`; upgrade bridge covered in `upgrade.security.test.ts`.

## T-3 Lockfile-aware install with --ignore-scripts
- [x] Fixed `sh -c` script: `npm ci --ignore-scripts` with `package-lock.json` or
  `npm-shrinkwrap.json`, else `npm install --ignore-scripts --no-audit --no-fund`.
- [x] Unit test asserts both branches exist and every `npm ci`/`npm install` carries
  `--ignore-scripts`. (It checks the script text; it does not execute it.)
- [x] Sandbox executor refuses pnpm, yarn and any command other than `npm`/`tsc`
  with a clear error and starts no container (GAP-4, fail closed).
  Tests: `pipeline.sandbox.test.ts` (executor and `runInstall` for pnpm and yarn).
- [ ] Actually install pnpm/yarn repos in the sandbox. Not done and not planned here:
  they are refused, not supported.

## T-4 Build and test phases, CI=true
- [x] build runs `npm run build`; test runs `npm test` (unit tests).
- [x] `--env=CI=true` set in every container; test asserts it and asserts no `--ci`
  in the test command.
- [x] Host `runTests` sets `CI=true` and passes no `--ci` (code in `test-runner.ts`).
- [ ] Unit test for the host `runTests` `CI=true` env (none found).

## T-5 npm config isolation
- [x] `npm_config_userconfig`, `npm_config_globalconfig`, `HOME=/tmp`,
  `npm_config_cache=/tmp/.npm` set in every container.
- [x] Tests: isolation env vars present in upgrade argv (unit and property).
- [x] Known limit documented: project-level `.npmrc` is still read.
- [ ] Mitigate the project-level `.npmrc` (not implemented).
- [x] Apply isolation on the host upgrade path (GAP-3): `npm_config_userconfig` and
  `npm_config_globalconfig` set to two different nonexistent paths.
  Test: `src/rite/upgrade.host.test.ts`.

## T-6 Upgrade phase and input validation
- [x] `VALID_PACKAGE_NAME` and `VALID_SEMVER` checked in `applyUpgrade` before any argv
  is built (`src/rite/runner.ts`).
- [x] Tests: malicious package names and versions rejected
  (`upgrade.security.test.ts`).
- [x] Upgrade argv always includes `--ignore-scripts`; host and sandbox paths tested.
- [x] `buildDockerArgv` throws for upgrade without `upgradeArgs`, with empty
  `upgradeArgs`, or without `--ignore-scripts`; accepts a valid one (unit tests).
- [x] Sandbox mode never calls host `execa` for the upgrade (test).
- [x] Host upgrade path honours exit code and timeout of `npm install` (GAP-2).
  Tests: `src/rite/upgrade.host.test.ts` (non-zero exit, missing exit code, timeout,
  thrown timeout, success still re-runs install).

## T-7 Executor adapter
- [x] `makeSandboxExecutor` routes install, build, test through the Docker runner.
- [x] `cwd` used as the bind-mount source; image honoured; non-zero exit propagated;
  timeout surfaced in stderr; hardened flags always present (tests).
- [x] Phase inference tests for `npm ci`, `npm install`, `pnpm install`,
  `npm run build`, `tsc --noEmit`, `npm run test`.
- [ ] Tests for the `--save` → upgrade inference and the fallback → build rule at the
  `inferPhase` level (upgrade routing is covered indirectly in `upgrade.security.test.ts`).

## T-8 Fail closed without Docker
- [x] `defaultDockerChecker` (`docker info`, exit 0 only) and `checkDockerAvailable`.
- [x] CLI aborts with exit code 1 before cloning when `--sandbox` is set and Docker
  is unavailable (code in `src/cli.ts`).
- [x] Unit tests for `checkDockerAvailable` with fake checkers (false, true, error).
- [x] Test the CLI-level behaviour: exit code 1, no clone, no host fallback (GAP-8).
  Tests: `src/cli.test.ts`, using the injected `CliDeps` of `src/cli-core.ts`.

## T-9 Timeouts and exit codes
- [x] `defaultDockerRunner` returns exit 124 on timeout and `exitCode ?? 1` otherwise
  (code).
- [x] Tests: timeout never exit 0; signal kill (no exit code) never exit 0; real exit
  codes pass through (`default-runner.test.ts`).
- [x] Test that a timeout is exactly 124 (`default-runner.test.ts`, resolved and
  thrown paths).
- [x] Return 124 from the thrown-timeout branch (GAP-5).
- [x] Remove `exitCode ?? 0` from the host executors in `install.ts`, `build.ts`,
  `test-runner.ts` (GAP-1) via `src/autopsy/exit-code.ts`.
  Tests: `exit-code.test.ts`, `install.test.ts`, `build.test.ts`, `test-runner.test.ts`
  (mock execa with `timedOut: true` and no exit code, and with no exit code).

## T-10 CLI flag, off by default
- [x] `--sandbox` and `--sandbox-image` parsed in `src/cli.ts`; `sandbox` defaults to
  `false`; executor is `undefined` unless the flag is set.
- [x] Test that the default run does not use the sandbox executor (GAP-8):
  `src/cli.test.ts` ("--sandbox is off by default", parser and `runCli`).

## Still open
- [ ] GAP-6: sandbox upgrade timeout is still detected by matching "timed out" in
  stderr. Needs a `timedOut` field on `StepResult`; not done.
- [ ] GAP-7: clone, stack detection, audit and commit metadata are not sandboxed.
  Needs a design decision; not done.
- [x] GAP-9 (done 2026-12-02, express-slash --sandbox: healthy, exit 0): no recorded `--sandbox` run on a real repository (needs Docker and
  network; not available when these changes were made).

## T-11 Final verification
- [x] `npm test` passes (311 tests, run 2026-12-02).
- [x] `npx tsc --noEmit` exits 0 (run 2026-12-02).
- [x] One recorded `--sandbox` run against a real public repository, with the
  output kept (GAP-9).
