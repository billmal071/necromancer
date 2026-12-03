# Rite replacement step – Requirements

## Problem (reproduced in Docker)

`ngrx/store-devtools` builds with the dependency `uglifyjs ^2.4.10`. The build dies with a
stack trace through `/work/node_modules/uglifyjs/lib/...` (`TypeError: sys.error is not a
function`). `npm view uglifyjs deprecated` returns
`uglifyjs is deprecated - use uglify-js instead.`

The planner cannot fix this: latest equals the pinned version, so the planner skips it, and a
version bump of the same package cannot help. The fix is to replace the deprecated package with
the one npm names, first at the same major (`uglify-js ^2`, which still ships the `uglifyjs` bin
and runs on modern Node), then at the latest major.

## Requirements

- **R-1 Parse the replacement.** `parseReplacement(message, currentName)` extracts a name from
  "use X instead", "please use X", "replaced by X", "renamed to X" (case-insensitive). The name
  must pass the same strict package-name check used by `validateUpgradeInput`, must differ from
  `currentName`, and must contain no whitespace, shell characters or URL syntax. Otherwise
  the result is `undefined`.
- **R-2 Find culprits.** `culpritPackages(output, directDeps)` scans failing output for
  `node_modules/<name>/` and `node_modules/@scope/name/`, keeps only direct dependencies or
  devDependencies, de-duplicated, in order of first appearance, at most 3.
- **R-3 Discover replacements.** When the baseline build or test failed, culprits are computed
  from the first failing output. For each culprit, `npm view <name> deprecated` runs on the host
  through an injectable executor: read-only metadata call, 30 s timeout, never throws, name
  validated first, no repo code executed. When a replacement is named, `npm view <new> version`
  gives the replacement's latest (read-only, same rules).
- **R-4 Plan.** A `replace` step goes at the FRONT of the plan, before version bumps, and counts
  against the step budget. Locked packages are never replaced and never used as replacement
  targets. A version bump of a package that is being replaced is dropped.
- **R-5 Execute.** Tier 1 installs the replacement at the same major as the old pinned version
  (existing `^N.x` / `~0.M.x` logic) with `--save-dev` or `--save` matching the section the old
  package lived in, always `--ignore-scripts`, then `npm uninstall <old> --ignore-scripts`.
  Tier 2 is the replacement's latest. "Improved" and revert-on-regression are identical to
  upgrades; a failed uninstall restores the `package.json`/lockfile snapshot.
- **R-6 Sandbox.** The sandbox executor and `buildDockerArgv` accept for the upgrade phase only:
  `npm install <name>@<spec> <--save|--save-dev> --ignore-scripts` and
  `npm uninstall <name> --ignore-scripts`, with validated names. The existing upgrade form that
  also carries `--legacy-peer-deps` stays accepted. Everything else is refused. No Docker flag
  changes.
- **R-7 Report.** Heading reads `replaced uglifyjs with uglify-js@2.8.29 (tier 1)` using the
  version read back from `node_modules`. The reason line quotes the npm deprecation message.
  A version that was not installed is never claimed.
- **R-8 Tests.** Vitest and fast-check cover each requirement. Property: a parse result never
  contains characters outside the package-name charset.

## Known limits

- A project-level `.npmrc` is still read by npm in the install/uninstall step.
- The metadata calls run on the host (no repo code), also when `--sandbox` is set. They use the
  registry the host npm is configured for, with user/global npm config ignored.
- Only deprecation messages in the four listed shapes are understood.
