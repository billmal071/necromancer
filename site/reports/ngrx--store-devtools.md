# Resurrection Report: ngrx/store-devtools

Generated from autopsy taken at: 2026-12-03T09:46:44.446Z
Rite duration: 71.1 s

## What was dead

- **Repo:** https://github.com/ngrx/store-devtools
- **Last commit:** a08f7366 (2017-07-18T12:42:50-05:00)
- **Repo age:** ~114 months
- **Node version:** v24.22.1
- **Package manager:** yarn

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ❌ 1 |
| test    | ✅ 0 |

**First failing output:**
```
(node:38) [DEP0128] DeprecationWarning: Invalid 'main' field in '/work/package.json' of './bundles/store-devtools.umd.js'. Please either fix that or report it to the module author
(Use `node --trace-deprecation ...` to show where the warning was created)
(node:38) [DEP0060] DeprecationWarning: The `util._extend` API is deprecated. Please use Object.assign() instead.
Warning: '@angular/core' is imported by release/src/instrument.js, but could not be resolved – treating it as an external dependenc…
```

**Dependency issues found:** 28

## What changed

### replaced uglifyjs with uglify-js@2.8.29 (tier 1)

**Reason:** deprecated. npm says: "uglifyjs is deprecated - use uglify-js instead." (saved in `devDependencies`)
**Tier 1** (highest in current major, requested `^2.x`): improved, kept

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ✅ 0 |

## What still needs a human

Nothing — the build is green.

## Verdict

**Resurrected ✅**
