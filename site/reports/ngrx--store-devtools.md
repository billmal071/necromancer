# Resurrection Report: ngrx/store-devtools

Generated from autopsy taken at: 2026-12-03T11:18:28.352Z
Rite duration: 192.0 s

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
… extract_declarations_from_unreachable_code (/work/node_modules/uglifyjs/lib/compress.js:620:20)
    at /work/node_modules/uglifyjs/lib/compress.js:456:21
    at Array.reduce (<anonymous>)
    at eliminate_dead_code (/work/node_modules/uglifyjs/lib/compress.js:454:37)
    at tighten_body (/work/node_modules/uglifyjs/lib/compress.js:209:30)
    at /work/node_modules/uglifyjs/lib/compress.js:1013:21
    at AST_Function.optimize (/work/node_modules/uglifyjs/lib/compress.js:114:23)

Node.js v22.23.5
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
