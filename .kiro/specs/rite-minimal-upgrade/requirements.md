# Rite minimal upgrade: requirements

## Problem

Running the sandbox on 34 real abandoned repos showed that the Rite planner
upgrades every package straight to its latest version
(`toVersion = issue.latest` in `src/rite/planner.ts`). Major jumps (lodash 3 to
4, commander 2 to 15, chalk 1 to 6) break APIs, and no repo reached
`resurrected`. This contradicts `product.md`: prefer the smallest change that
makes the build pass.

## Requirements (EARS)

R1. The planner shall give each upgrade step an ordered list of tiers.
R2. Tier 1 shall target the highest version inside the pinned version's current
    major, expressed as the npm range `^<major>.x`.
R3. When the pinned major is 0, tier 1 shall use `~0.<minor>.x` instead.
R4. Tier 1 shall be omitted when the pinned string cannot be parsed into a
    major and minor.
R5. Tier 2 shall target the exact latest version (today's behaviour). It shall
    be omitted when latest is unknown, fails strict semver validation, or lies
    inside the tier-1 range (tier 1 would already have installed it).
R6. The planner shall stay pure and deterministic: no network, no LLM, no
    clock. The tier-1 range is computed from the pinned version string only.
R7. If the pinned version is already the highest in its range, the runner shall
    detect this after the install (installed version unchanged), skip the
    build/test re-run for that tier, and continue to tier 2.
R8. The runner shall run tier 2 only if tier 1 did not improve the result, or
    tier 1 does not exist.
R9. "Improved" is deterministic: install, build and test (when present) all
    exit 0, or the number of green phases strictly increased versus the state
    before the attempt. A regression (a phase that was green turns red) takes
    precedence over a count increase and is never "improved".
R10. If an attempt regresses, fails to apply, or times out, the runner shall
    restore `package.json` and the lockfiles to their pre-attempt contents from
    an in-memory snapshot (never git) before the next tier or step.
R11. Each tier attempt counts once against the step budget. The runner shall
    never perform more attempts than `budget.maxSteps`.
R12. Every range and version shall pass a strict regex before reaching a
    command line. Range regex: `^(?:\^[1-9][0-9]{0,8}\.x|~0\.[0-9]{1,9}\.x)$`.
    Exact versions keep the existing strict semver regex.
R13. The runner shall keep `--ignore-scripts`, `--save`, `--legacy-peer-deps`,
    the host npm-config isolation, and the sandbox executor routing for the
    upgrade install. No sandbox flag is changed.
R14. The report shall show, per attempt, the tier, the requested range or
    version, and what happened. It shall show an installed version only when it
    was read back from `node_modules`. It shall never claim a version that was
    not installed: a reverted or failed attempt is shown as unchanged.
R15. Tests: unit tests plus fast-check properties for: never exceeds the step
    budget, tier order, a range never changes major, ranges always pass
    validation, restore on regression.

## Out of scope

- Restoring `node_modules` after a restore (the next install rewrites it).
- Querying the registry from the planner.
- Changing sandbox flags or defaults.
