# Rite minimal upgrade: tasks

## T-1 Types and pure tier logic
- [x] Add `UpgradeTier`, `AttemptInfo`, optional `tiers` and `attempt` to `src/rite/types.ts`.
- [x] Add `src/rite/tiers.ts` (range, validation, planTiers, classify).

## T-2 Planner
- [x] `planUpgrades` fills `tiers` for each step; still pure; cap unchanged.

## T-3 Runner
- [x] Snapshot/restore of package.json and lockfiles via fs (no git).
- [x] Tiered attempts, attempt-based budget, classification, no-op detection.
- [x] Spec validation accepts exact semver or strict range only.
- [x] `--ignore-scripts`, config isolation and executor routing unchanged.

## T-4 Report
- [x] Per-attempt heading, tier line, "not installed" wording for reverted/failed.
- [x] PR body and "still needs a human" use the same wording.
- [x] A reverted attempt no longer counts toward the `partial` verdict.

## T-5 Tests (written, NOT yet run)
- [x] `src/rite/tiers.test.ts` unit tests.
- [x] `src/rite/tiers.property.test.ts` fast-check: major never changes, ranges
      pass validation, tier order, planner deterministic and within budget.
- [x] `src/rite/runner.tiers.test.ts`: tier 2 only after tier 1 fails to
      improve, budget counts attempts, restore on regression, restore snapshot
      bytes, no-op detection, safety flags, property: attempts never exceed budget.
- [x] `src/report/tiers.render.test.ts` for headings, PR body, verdict.

## T-6 Docs
- [x] README: describe the two-tier upgrade and the limit on `node_modules`.

## T-7 Verify
- [ ] `npm test` and `npx tsc --noEmit`. Not done: the shell tool was denied
      in this session (non-interactive mode), so nothing could be executed.
- [ ] Security steering asks for a run against a real public repo with
      `--sandbox`. Not done, same reason.
