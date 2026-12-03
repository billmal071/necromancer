# Resurrection Report: vadimdemedes/ronin

Generated from autopsy taken at: 2026-12-03T11:12:36.181Z
Rite duration: 87.8 s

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

> ronin@0.3.11 test
> ./node_modules/.bin/mocha



  Ronin
    Setup
      ✓ should setup application with no arguments
      ✓ should setup application with root path
      ✓ should setup application with arguments
      ✓ should setup application with arguments using .set()
    Commands
      ✓ should show root help
      1) should show help for individual command
      2) should execute command with no arguments
      3) should execute command with an option and argument
      4) sh…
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

> ronin@0.3.11 test
> ./node_modules/.bin/mocha



  Ronin
    Setup
      ✓ should setup application with no arguments
      ✓ should setup application with root path
      ✓ should setup application with arguments
      ✓ should setup application with arguments using .set()
    Commands
      ✓ should show root help
      1) should show help for individual command
      2) should execute command with no arguments
      3) should execute command with an option and argument
      4) sh…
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
npm error A complete log of this run can be found in: /tmp/.npm/_logs/2026-12-03T11_14_04_588Z-debug-0.log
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

> ronin@0.3.11 test
> ./node_modules/.bin/mocha



  Ronin
    Setup
      ✓ should setup application with no arguments
      ✓ should setup application with root path
      ✓ should setup application with arguments
      ✓ should setup application with arguments using .set()
    Commands
      ✓ should show root help
      1) should show help for individual command
      2) should execute command with no arguments
      3) should execute command with an option and argument
      4) sh…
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

> ronin@0.3.11 test
> ./node_modules/.bin/mocha



  Ronin
    Setup
      ✓ should setup application with no arguments
      ✓ should setup application with root path
      ✓ should setup application with arguments
      ✓ should setup application with arguments using .set()
    Commands
      ✓ should show root help
      1) should show help for individual command
      2) should execute command with no arguments
      3) should execute command with an option and argument
      4) sh…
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
**Model's explanation (unverified):** Program's constructor calls basename(process.argv[1]), which throws when process.argv[1] is undefined. Earlier tests set process.argv to a short array, so the constructor now throws. Fall back to an empty string when argv[1] is missing.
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
