# Rite minimal upgrade: design

## New module `src/rite/tiers.ts` (pure)

- `VALID_RANGE`, `VALID_SEMVER`, `isValidSpec(spec)`.
- `tier1Range(pinned): string | undefined`. Parses `^[\^~>=v\s]*(\d+)\.(\d+)` from
  the pinned string. major > 0 gives `^<major>.x`; major 0 gives
  `~0.<minor>.x`; unparsable gives `undefined`.
- `latestInRange(range, latest): boolean`. Same major (or same `0.minor`).
- `planTiers(pinned, latest): UpgradeTier[]`. Tier 1 (if any) then tier 2 (if
  any, per R5). Order is always `[1, 2]`.
- `greenPhases(phases)`, `isFullyGreen`, `hasRegression(before, after)`,
  `classify(before, after): 'improved' | 'regressed' | 'no-change'`.

## Types (`src/rite/types.ts`)

- `UpgradeTier { tier: 1 | 2; spec: string; kind: 'range' | 'exact' }`.
- `UpgradeStep.tiers?: UpgradeTier[]` (optional so older callers still compile;
  the planner always sets it). `toVersion` stays and equals latest.
- `AttemptInfo { tier; requested; kind; result; installedVersion?; reverted }`
  where `result` is `improved | no-change | regressed | no-op | apply-failed |
  timed-out`.
- `StepOutcome.attempt?: AttemptInfo`. One `StepOutcome` per attempt, so
  `stepsExecuted.length` equals attempts used.

## Runner (`src/rite/runner.ts`)

```
baseline = phases from autopsy
attempts = 0
for step in plan:
  for tier in step.tiers (ordered):
    if attempts >= maxSteps: stop everything
    attempts++
    snapshot = read package.json + lockfiles (missing = null)
    installedBefore = read node_modules/<pkg>/package.json version
    applyUpgrade(pkg@spec)               # validated, --ignore-scripts, executor routed
    failed/timeout  -> restore, record, next tier
    installedAfter == installedBefore (both known) -> restore, record no-op, next tier
    run install, build, test
    classify(baseline, after)
      improved   -> keep, baseline = after, record; if green: done; else next step
      regressed  -> restore, record, next tier
      no-change  -> keep (accumulate, as before), record, next tier
```

Only `regressed`, `apply-failed`, `timed-out` and `no-op` restore. A
`no-change` attempt is kept so that two partial fixes can add up, matching the
old behaviour and the requirement text.

`restore` writes back snapshot bytes, or removes the file if it did not exist
before. It never throws; a failed restore is recorded in the attempt stderr.

`installedVersion` is read from `node_modules/<pkg>/package.json` after the
verification install. The package name is validated with `VALID_PACKAGE_NAME`
before the path is built. It is `undefined` when unreadable, and the report then
says "not verified".

## Validation

`validateUpgradeInput(pkg, spec)` accepts a spec that matches `VALID_SEMVER` or
`VALID_RANGE`, and nothing else.

## Report (`src/report/render.ts`)

Heading per attempt:

- kept: `### pkg: 1.2.0 → ^1.x (tier 1, installed 1.9.3)`
- no verified version: `### pkg: 1.2.0 → ^1.x (tier 1, installed version not verified)`
- reverted/failed: `### pkg: 1.2.0 (unchanged) — tried ^1.x (tier 1, reverted)`

A `**Tier:**` line states the result. Outcomes without `attempt` render as before.
PR body lines follow the same wording.

## Known limits

- After a restore, `node_modules` still reflects the failed attempt until the
  next install.
- "Pinned already highest in range" is only detectable after the install, so
  that attempt still counts against the budget.
