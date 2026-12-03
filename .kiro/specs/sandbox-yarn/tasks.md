# Sandbox yarn classic support: tasks

Tick a task only when it has code and tests. Ticked means written, not yet run (see T-7).

- [x] T-1 `packageManager` option and `YARN_INSTALL_SCRIPT` in `src/sandbox/runner.ts`
  (code + tests in `src/sandbox/runner.test.ts`: argv, fixed script, `--ignore-scripts`,
  no expansion syntax, all Docker flags unchanged).
- [x] T-2 Executor accepts only `yarn install` as the install phase
  (code + tests in `src/sandbox/pipeline.sandbox.test.ts`).
- [x] T-3 `yarn add` / `yarn run` / bare `yarn` / other subcommands refused; pnpm still
  refused with the same error; no container started (tests in `pipeline.sandbox.test.ts`).
- [x] T-4 Launcher so build/test can call `yarn` (code in the script; script text
  asserted in `runner.test.ts`). Behaviour inside a real container is unverified, see T-7.
- [x] T-5 Autopsy wiring: `runInstall(..., 'yarn', executor)` routes to the install
  phase (test in `pipeline.sandbox.test.ts`); host path unchanged (`install.test.ts`).
  No change to `install.ts` was needed.
- [ ] T-6 README sandbox section updated (docs only, no test; done, left unticked
  because it has no test).
- [ ] T-7 Run `npm test`, `npx tsc --noEmit`, then the CLI with `--sandbox` on a real
  public yarn repo and keep the output (requires Docker and a shell). Not done.
