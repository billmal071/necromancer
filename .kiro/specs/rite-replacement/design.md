# Rite replacement step – Design

## Modules

| File | Role |
|---|---|
| `src/rite/package-name.ts` | Shared `VALID_PACKAGE_NAME`, `isValidPackageName` (moved out of `runner.ts`). |
| `src/rite/replacement.ts` | Pure: `parseReplacement`, `culpritPackages`. No I/O. |
| `src/rite/replace-plan.ts` | I/O edge: reads `package.json`, calls the metadata executor, returns `UpgradeStep[]` of kind `replace`. |
| `src/rite/planner.ts` | `planUpgrades(report, locked, budget, replacements = [])` puts replacements first. |
| `src/rite/runner.ts` | `applyReplacement` (install new, uninstall old) next to `applyUpgrade`; shared `runNpmCommand`. |
| `src/sandbox/runner.ts` | `validateUpgradeArgs` enforces the accepted argv forms for the upgrade phase. |
| `src/sandbox/executor.ts` | Maps `npm uninstall` and `--save-dev` installs to the upgrade phase; refuses invalid argv without starting a container. |
| `src/report/render.ts` | Heading and reason line for replace steps. |

## Types

```ts
interface ReplacementInfo {
  oldPackage: string;
  newPackage: string;
  section: 'dependencies' | 'devDependencies';
  deprecationMessage: string;      // npm text, shown quoted in the report
}
interface UpgradeStep { ...; kind?: 'replace'; replacement?: ReplacementInfo }
interface RiteOptions { ...; metadataExecutor?: Executor }
```

For a replace step `package` is the old package, `fromVersion` the old pinned spec, `toVersion`
the replacement's latest (or `unknown`), `reason` is `deprecated`, `tiers` come from
`planTiers(oldPinned, newLatest)`: tier 1 `^N.x` from the old major, tier 2 the replacement's
latest when it lies outside that range.

## Flow

1. `runRite` returns early for `green` / `unsupported` as before.
2. `findReplacementSteps(report, locked, metadataExecutor)`:
   first failing output of build, then test; if it contains `node_modules/`, read `package.json`;
   `culpritPackages`; per culprit `npm view <name> deprecated`; `parseReplacement`;
   `npm view <new> version`; build the step. Every failure path yields no step. Never throws.
3. `planUpgrades(..., replacements)` returns `[...replacements, ...upgrades]` capped at
   `maxSteps`, minus upgrades of replaced packages and minus locked packages.
4. The attempt loop is unchanged except: the apply function is `applyReplacement` for replace
   steps, the version read back is the new package's, and no-op detection is skipped (the
   uninstall changes state even if the new package was already present).
5. Any failing install or uninstall returns an error; the existing apply-failed path restores the
   snapshot (`package.json`, lockfiles) and does not run verification.

## Security notes

- Names pass `isValidPackageName` (the strict regex plus a 214 character cap) before use in any
  argv, path or metadata call. Specs pass `isValidSpec`.
- The sandbox argv check is positional, not a substring check. An extra flag, an unknown subcommand
  or a name containing shell characters is refused.
- Metadata calls run in the OS temp directory, not in the repo, so a repo `.npmrc` is not read by them.
- Deprecation text comes from the registry and is untrusted. It is only parsed by anchored regexes
  and rendered as a single redacted, truncated line.
- No Docker flag changes.
