# Resurrection Report: vadimdemedes/ronin

Generated from autopsy taken at: 2026-12-03T11:18:28.352Z
Rite duration: 255.8 s

## What was dead

- **Repo:** https://github.com/vadimdemedes/ronin
- **Last commit:** d49108e0 (2017-01-09T23:22:44+02:00)
- **Repo age:** ~120 months
- **Node version:** v24.22.1
- **Package manager:** npm

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 6 |

**First failing output:**
```
…rocess.processImmediate (node:internal/timers:484:21)

  6) Ronin Middleware should execute middleware:
     TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string. Received undefined
      at basename (node:path:1490:5)
      at new Program (build/program.js:39:17)
      at createProgram (index.js:5:9)
      at createProgram (test/ronin.test.js:215:9)
      at Context.<anonymous> (test/ronin.test.js:195:18)
      at process.processImmediate (node:internal/timers:484:21)



```

**Dependency issues found:** 21

## What changed

### minimist: <=0.2.3 → ~0.2.x (tier 1, installed 0.2.4)

**Reason:** advisory (critical)
**Tier 1** (highest in current major, requested `~0.2.x`): no change in results, kept

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 6 |

```
…rocess.processImmediate (node:internal/timers:484:21)

  6) Ronin Middleware should execute middleware:
     TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string. Received undefined
      at basename (node:path:1490:5)
      at new Program (build/program.js:39:17)
      at createProgram (index.js:5:9)
      at createProgram (test/ronin.test.js:215:9)
      at Context.<anonymous> (test/ronin.test.js:195:18)
      at process.processImmediate (node:internal/timers:484:21)



```

### fsevents: <=1.2.10 → ^1.x not installed (tier 1, reverted, still <=1.2.10)

**Reason:** advisory (critical)
**Tier 1** (highest in current major, requested `^1.x`): npm install failed, reverted

| Phase   | Exit code |
|---------|-----------|
| install | ❌ 1 |
| build   | ❌ 1 |

```
npm error code EBADPLATFORM
npm error notsup Unsupported platform for fsevents@1.2.13: wanted {"os":"darwin"} (current: {"os":"linux"})
npm error notsup Valid os:  darwin
npm error notsup Actual os: linux
npm error A complete log of this run can be found in: /tmp/.npm/_logs/2026-12-03T11_20_05_060Z-debug-0.log
```

### growl: <1.10.0 → ^1.x (tier 1, installed 1.10.5)

**Reason:** advisory (critical)
**Tier 1** (highest in current major, requested `^1.x`): no change in results, kept

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 6 |

```
…rocess.processImmediate (node:internal/timers:484:21)

  6) Ronin Middleware should execute middleware:
     TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string. Received undefined
      at basename (node:path:1490:5)
      at new Program (build/program.js:39:17)
      at createProgram (index.js:5:9)
      at createProgram (test/ronin.test.js:215:9)
      at Context.<anonymous> (test/ronin.test.js:195:18)
      at process.processImmediate (node:internal/timers:484:21)



```

### lodash: <=4.17.20 → ^4.x (tier 1, installed 4.18.1)

**Reason:** advisory (critical)
**Tier 1** (highest in current major, requested `^4.x`): no change in results, kept

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 6 |

```
…rocess.processImmediate (node:internal/timers:484:21)

  6) Ronin Middleware should execute middleware:
     TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string. Received undefined
      at basename (node:path:1490:5)
      at new Program (build/program.js:39:17)
      at createProgram (index.js:5:9)
      at createProgram (test/ronin.test.js:215:9)
      at Context.<anonymous> (test/ronin.test.js:195:18)
      at process.processImmediate (node:internal/timers:484:21)



```

## AI-assisted repairs

> ⚠️ Everything in this section was written by a language model, not verified beyond the build and test exit codes, review before use.

- **Model:** kiro
- **Attempts:** 1 of 3 allowed, 1 kept
- **Before the AI stage:** install ✅ 0, build ✅ 0, test ❌ 6
- **After the AI stage:** install ✅ 0, build ✅ 0, test ✅ 0
- **Stopped:** build and tests are green
- **Kept edits:** `ai.patch` (`build/program.js`)

### Attempt 1: kept

**Outcome:** edits kept (more phases exit 0 than before)
**Model's explanation (unverified):** The Program constructor calls basename(process.argv[1]), which throws when argv[1] is undefined. This happens because an earlier test leaves process.argv with fewer entries. The fix is to fall back to an empty string when argv[1] is missing, so the constructor no longer throws.
**Exit codes after the edits:** install ✅ 0, build ✅ 0, test ✅ 0

```diff
--- a/build/program.js
+++ b/build/program.js
@@ -36,7 +36,7 @@
   function Program(options) {
     _classCallCheck(this, Program);
 
-    this.name = basename(process.argv[1]);
+    this.name = basename(process.argv[1] || "");
     this.path = normalize(process.cwd());
     this.delimiter = " ";
     this.stdout = process.stdout;
```

## What still needs a human

The build and tests pass only with the AI-assisted edits listed above. A human must review `ai.patch` before using it.

## Verdict

**Resurrected ✅** (resurrected with AI-assisted edits: not a dependency-only result. The edits are in `ai.patch` and need human review.)
