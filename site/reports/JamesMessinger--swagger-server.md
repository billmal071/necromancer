# Resurrection Report: JamesMessinger/swagger-server

Generated from autopsy taken at: 2026-12-01T15:21:51.868Z
Rite duration: 66.3 s

## What was dead

- **Repo:** https://github.com/JamesMessinger/swagger-server
- **Last commit:** 7afa6bdb (2018-04-11T05:53:42-05:00)
- **Repo age:** ~105 months
- **Node version:** v24.22.1
- **Package manager:** npm

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ❌ 2 |
| test    | ❌ 1 |

**First failing output:**
```

> swagger-server@1.0.0-alpha.19 build
> jshint . --verbose && jscs . --verbose

lib/application.js: line 130, col 9, 'mockRange' was used before it was defined. (W003)

lib/handlers.js: line 125, col 5, If a strict mode function is executed using function invocation, its 'this' value will be undefined. (W040)

2 errors
```

**Dependency issues found:** 84

## What changed

### lodash: 3.10.1 → 4.18.1

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ❌ 1 |
| build   | ❌ 2 |
| test    | ❌ 1 |

```
npm error code EUSAGE
npm error
npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.
npm error
npm error Missing: openapi-types@12.1.3 from lock file
npm error
npm error Clean install a project
npm error
npm error Usage:
npm error npm ci
npm error
npm error Options:
npm error [--install-strategy <hoisted|nested|shallow|linked>] [--legacy-bundling]
npm error …
```

### mockery: 1.7.0 → 2.1.0

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ❌ 1 |
| build   | ❌ 2 |
| test    | ❌ 1 |

```
npm error code EUSAGE
npm error
npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.
npm error
npm error Missing: openapi-types@12.1.3 from lock file
npm error
npm error Clean install a project
npm error
npm error Usage:
npm error npm ci
npm error
npm error Options:
npm error [--install-strategy <hoisted|nested|shallow|linked>] [--legacy-bundling]
npm error …
```

### request: * → unknown

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ❌ 1 |
| build   | ❌ 2 |
| test    | ❌ 1 |

```
npm error code EUSAGE
npm error
npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.
npm error
npm error Missing: openapi-types@12.1.3 from lock file
npm error
npm error Clean install a project
npm error
npm error Usage:
npm error npm ci
npm error
npm error Options:
npm error [--install-strategy <hoisted|nested|shallow|linked>] [--legacy-bundling]
npm error …
```

### json-schema: <0.4.0 → unknown

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ❌ 1 |
| build   | ❌ 2 |
| test    | ❌ 1 |

```
npm error code EUSAGE
npm error
npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.
npm error
npm error Missing: openapi-types@12.1.3 from lock file
npm error
npm error Clean install a project
npm error
npm error Usage:
npm error npm ci
npm error
npm error Options:
npm error [--install-strategy <hoisted|nested|shallow|linked>] [--legacy-bundling]
npm error …
```

### growl: <1.10.0 → unknown

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ❌ 1 |
| build   | ❌ 2 |
| test    | ❌ 1 |

```
npm error code EUSAGE
npm error
npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.
npm error
npm error Missing: openapi-types@12.1.3 from lock file
npm error
npm error Clean install a project
npm error
npm error Usage:
npm error npm ci
npm error
npm error Options:
npm error [--install-strategy <hoisted|nested|shallow|linked>] [--legacy-bundling]
npm error …
```

### underscore: <=1.13.7 → unknown

**Reason:** advisory (critical)

| Phase   | Exit code |
|---------|-----------|
| install | ❌ 1 |
| build   | ❌ 2 |
| test    | ❌ 1 |

```
npm error code EUSAGE
npm error
npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.
npm error
npm error Missing: openapi-types@12.1.3 from lock file
npm error
npm error Clean install a project
npm error
npm error Usage:
npm error npm ci
npm error
npm error Options:
npm error [--install-strategy <hoisted|nested|shallow|linked>] [--legacy-bundling]
npm error …
```

## What still needs a human

**Final build status:** `install-failed`

**Steps that did not reach green:**
- lodash (3.10.1 → 4.18.1): build failed, tests failed
- mockery (1.7.0 → 2.1.0): build failed, tests failed
- request (* → unknown): build failed, tests failed
- json-schema (<0.4.0 → unknown): build failed, tests failed
- growl (<1.10.0 → unknown): build failed, tests failed
- underscore (<=1.13.7 → unknown): build failed, tests failed

A human should review the remaining failures and apply manual fixes.

## Verdict

**Still dead ❌**
