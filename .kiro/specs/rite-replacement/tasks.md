# Rite replacement step – Tasks

A task is ticked only when it has code AND tests. Tests were written but not run (no shell
available when this was implemented); T-9 stays open until someone runs them.

## T-1 Shared package-name check
- [x] `src/rite/package-name.ts` exports `VALID_PACKAGE_NAME` and `isValidPackageName`; `runner.ts` imports it. (exercised by `replacement.test.ts`, `replace-argv.test.ts`)

## T-2 Pure parsing
- [x] `parseReplacement` in `src/rite/replacement.ts`.
- [x] `culpritPackages` in `src/rite/replacement.ts`.
- [x] Unit tests and property tests in `src/rite/replacement.test.ts`.

## T-3 Types
- [x] `ReplacementInfo`, `UpgradeStep.kind/replacement`, `RiteOptions.metadataExecutor` in `src/rite/types.ts` (type-checked through the tests below).

## T-4 Discovery
- [x] `findReplacementSteps` in `src/rite/replace-plan.ts`.
- [x] Tests in `src/rite/replace-plan.test.ts` (fake executor, temp dir).

## T-5 Planner
- [x] `planUpgrades` accepts replacement steps, puts them first, respects budget and locks.
- [x] Tests in `src/rite/planner.replace.test.ts` (unit + property).

## T-6 Execution
- [x] `applyReplacement` and wiring in `runRite`.
- [x] Tier order and restore-on-regression tests in `src/rite/runner.replace.test.ts`.

## T-7 Sandbox
- [x] `validateUpgradeArgs` in `src/sandbox/runner.ts`, used by `buildDockerArgv`.
- [x] Executor phase mapping and refusal in `src/sandbox/executor.ts`.
- [x] Tests in `src/sandbox/replace-argv.test.ts`.

## T-8 Report
- [x] Heading and reason line for replace steps in `src/report/render.ts`.
- [x] Tests in `src/report/replace.render.test.ts`.

## T-9 Verification (not done by the implementer)
- [ ] `npm test` passes.
- [ ] `npx tsc --noEmit` exits 0.
- [ ] Real run: `necromancer https://github.com/ngrx/store-devtools --sandbox` shows
  `replaced uglifyjs with uglify-js@2.8.29 (tier 1)`; output kept per `security.md`.
