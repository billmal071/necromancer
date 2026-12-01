# Resurrection Report: app-json/app.json

Generated from autopsy taken at: 2026-12-01T15:32:38.040Z
Rite duration: 479.3 s

## What was dead

- **Repo:** https://github.com/app-json/app.json
- **Last commit:** daf4bfa4 (2017-01-12T16:29:56-05:00)
- **Repo age:** ~120 months
- **Node version:** v24.22.1
- **Package manager:** npm

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 30 |

**First failing output:**
```

> app.json@1.3.0 test
> mocha

```

**Dependency issues found:** 44

## What changed

### open: 0.0.5 → 11.0.4

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ❌ 1 |
| build   | ✅ 0 |
| test    | ❌ 127 |

```
npm warn deprecated superagent@0.17.0: Please upgrade to superagent v10.2.2+, see release notes at https://github.com/forwardemail/superagent/releases/tag/v10.2.2 - maintenance is supported by Forward Email @ https://forwardemail.net
npm warn deprecated querystring@0.2.0: The querystring API is considered Legacy. new code should use the URLSearchParams API instead.
npm warn deprecated q@1.5.1: You or someone you depend on is using Q, the JavaScript Promise library that gave JavaScript developers…
```

### uglify-js: 2.8.29 → 3.19.3

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 30 |

```

> app.json@1.3.0 test
> mocha

```

### minimist: <=0.2.3 → unknown

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 30 |

```

> app.json@1.3.0 test
> mocha

```

### memjs: <=1.2.0 → unknown

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 30 |

```

> app.json@1.3.0 test
> mocha

```

### shell-quote: <=1.8.4 → unknown

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 30 |

```

> app.json@1.3.0 test
> mocha

```

### growl: <1.10.0 → unknown

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 30 |

```

> app.json@1.3.0 test
> mocha

```

## What still needs a human

**Final build status:** `test-failed`

**Steps that did not reach green:**
- open (0.0.5 → 11.0.4): tests failed
- uglify-js (2.8.29 → 3.19.3): tests failed
- minimist (<=0.2.3 → unknown): tests failed
- memjs (<=1.2.0 → unknown): tests failed
- shell-quote (<=1.8.4 → unknown): tests failed
- growl (<1.10.0 → unknown): tests failed

A human should review the remaining failures and apply manual fixes.

## Verdict

**Partial — needs attention ⚠️**
