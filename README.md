# Necromancer

Necromancer revives abandoned public Node.js repositories. Point it at a
GitHub URL and it clones the repo, runs a full autopsy (install, build, tests,
dependency audit, commit history), applies a minimal set of upgrade steps to
make the build green, and writes a resurrection report with a patch draft and
PR body.

Built with Kiro for Kiroween 2026 (Resurrection category). The `.kiro/`
folder holds the specs, steering, hooks, and MCP configuration used to build
it and is kept committed for judges to inspect.

Licence: Apache-2.0.

---

## What Necromancer does

1. **Validates** the input URL (`isValidGithubUrl` in `src/autopsy/clone.ts`):
   only `https://github.com/<owner>/<repo>` is accepted; credentials, query
   strings, fragments, `..` traversal sequences, and non-GitHub hostnames are
   all rejected.

2. **Autopsy** (`src/autopsy/pipeline.ts`): clones the repo into a temporary
   directory with `git clone --depth 50`, then runs in sequence:
   - stack detection (Node.js only; looks for `package.json`)
   - install (`npm install`, `pnpm install --frozen-lockfile`, or
     `yarn install --frozen-lockfile` depending on lock-file)
   - build (`npm run build`, or `tsc --noEmit` if no build script)
   - tests (`npm test` if a test script is present)
   - dependency audit (`npm audit` + outdated/deprecated checks)
   - commit metadata (last SHA and date, repo age in months)
   - output written to `<tmp>/autopsy.json`; stdout/stderr are redacted before
     storage (see Redaction below)

3. **Rite** (`src/rite/runner.ts` and `src/rite/planner.ts`): given the
   autopsy report, a pure planner function (`planUpgrades`) builds an ordered
   upgrade plan — advisory severity first, then semver distance — capped at a
   configurable step budget (default 10). The runner applies each upgrade with
   `npm install <pkg>@<version>`, re-runs install + build + test after each
   step, and stops as soon as the build goes green or the budget runs out.
   Locked packages are never modified. Output written to
   `<tmp>/rite-result.json`.

4. **Report** (`src/report/writer.ts`): writes three files to `out/<slug>/`:
   - `report.md` — human-readable resurrection report with four sections
     (What was dead, What changed, What still needs a human, Verdict)
   - `patch.diff` — `git diff HEAD` of the sandbox after the rite
   - `pr-body.md` — PR description suitable for pasting into a pull request

5. **Verdict**: one of four values defined in `src/report/types.ts`:
   - `resurrected` — rite reached green (build and tests both exit 0)
   - `healthy` — nothing needed repair and the build is green (the repo was never dead)
   - `partial` — some steps succeeded but the build did not go fully green
   - `still-dead` — no progress, unsupported stack, or error

Nothing is pushed or opened automatically. All output is local.

---

## Install

Requires Node >= 22.

```
npm install
npm run build
```

The compiled CLI is then available at `dist/cli.js`. Install globally:

```
npm install -g .
```

This registers the `necromancer` binary (declared in `package.json` under
`bin`).

---

## Usage

### CLI

```
necromancer <github-url> [--budget N] [--sandbox] [--sandbox-image IMAGE]
```

- `github-url` — HTTPS URL of a public GitHub repository
  (`https://github.com/<owner>/<repo>`)
- `--budget N` — maximum upgrade steps the rite may take (default: 10)
- `--sandbox` — run install, build, and test inside a locked-down Docker
  container instead of directly on the host (requires Docker)
- `--sandbox-image IMAGE` — Docker image to use with `--sandbox`
  (default: `node:22-slim`)

Output is written to `./out/<owner>--<repo>/`.

Exit codes: `0` when the verdict is `resurrected` or `healthy`; `1` for `partial`,
`still-dead`, or any error.

When `--sandbox` is set and Docker is not available (daemon not running,
`docker` not on `PATH`, or permission denied), the CLI prints an error and
exits with code 1 without touching the target repository. It never silently
falls back to running on the host.

Examples:

```
# Default: runs on the host
necromancer https://github.com/example/abandoned-app --budget 5

# Sandboxed: install/build/test run inside Docker
necromancer https://github.com/example/abandoned-app --sandbox

# Sandboxed with a custom image
necromancer https://github.com/example/abandoned-app --sandbox --sandbox-image node:20-alpine
```

### Docker run

The default Docker command starts the web viewer (see Web viewer below).
To run the CLI via Docker, override the entrypoint:

```
docker run --rm \
  --volume "$(pwd)/out:/app/out" \
  --entrypoint node \
  <image> dist/cli.js https://github.com/example/abandoned-app
```

---

## Pipeline details

```
CLI (src/cli.ts)
  └─ runAutopsy(url)          src/autopsy/pipeline.ts
       clone → detect-stack → install → build → test → audit → commit-meta
  └─ runRite(autopsy)         src/rite/runner.ts
       planUpgrades → apply steps one-by-one → re-run install+build+test
  └─ writeReport(autopsy, rite, outDir)   src/report/writer.ts
       render report.md + collect patch.diff + render pr-body.md
```

Each step calls `execa` on the host by default. When `--sandbox` is passed,
install, build, and test steps are routed through Docker via the sandbox
executor (see Docker sandbox runner below).

---

## Threat model

Necromancer handles untrusted public repositories. The following controls are
in place today.

### URL validation (`src/autopsy/clone.ts`)

`isValidGithubUrl()` enforces:

- Protocol must be `https:`.
- Hostname must be exactly `github.com` (no subdomains).
- No credentials in the authority (`user:pass@`).
- No query string or hash fragment.
- Path must be exactly `/<owner>/<repo>` (two segments after stripping `.git`).
- Owner and repo names are pattern-validated against GitHub's naming rules.
- `..` sequences are rejected before URL parsing can normalise them away.

### Redaction (`src/autopsy/redact.ts`)

`redactOutput()` scrubs stdout/stderr before anything is stored in a report:

- Home directory paths (`/Users/<name>/...`, `/home/<name>/...`) → `~/<rest>`
- GitHub PATs (`ghp_...`) → `[REDACTED_TOKEN]`
- npm tokens (`npm_...`) → `[REDACTED_TOKEN]`
- Bearer tokens → `Bearer [REDACTED_TOKEN]`
- Email addresses → `[REDACTED_EMAIL]`

### Docker sandbox runner (`src/sandbox/runner.ts`)

When `--sandbox` is passed, install, build, and test phases of the untrusted
repo run inside a locked-down container built from the argv produced by
`src/sandbox/runner.ts`:

- `--network=none` for build and test phases (install uses `bridge` to reach
  the npm registry)
- `--read-only` root filesystem with a tmpfs at `/tmp`
- `--cap-drop=ALL`
- `--security-opt=no-new-privileges`
- `--user=1001:1001` (non-root)
- `--pids-limit=256`
- `--memory=512m`, `--cpus=1` (configurable)
- Hard wall-clock timeout
- Repo mounted read-write only at `/work`
- Install command is `npm ci --ignore-scripts`

The Docker argv builder is tested in `src/sandbox/runner.test.ts`.
The pipeline wiring (Executor injection) is tested in
`src/sandbox/pipeline.sandbox.test.ts`.

The `applyUpgrade` step in the rite runner (`npm install <pkg>@<version>`) always
runs on the host even in sandbox mode, because it needs to modify
`package.json` and the lock file on the host filesystem before the sandboxed
install re-run reads them.

### Web viewer (`src/server.ts`)

The web viewer is read-only and never executes target repos. Security controls:

- Uses only Node built-ins (`node:http`, `node:fs/promises`); no `exec`,
  `spawn`, or `child_process`.
- Reports are served only from `site/reports/` (resolved to an absolute path
  at startup).
- Report names are validated against an allowlist regex
  (`/^[A-Za-z0-9_-]+\.md$/`) and then confirmed by a `resolve()`-based
  containment check and a `basename()` equality check.
- Content Security Policy: `default-src 'none'; style-src 'unsafe-inline'`
  — scripts, images, fonts, and frames are all blocked.
- All Markdown content is HTML-escaped before rendering; there is no raw HTML
  passthrough.
- `GET` only; non-GET methods return 405.

---

## Kiro usage

Kiro was used to spec, steer, and automate the entire build. All Kiro
configuration is committed under `.kiro/`.

### Specs (`.kiro/specs/`)

Each pipeline stage has its own spec directory with three files:

| Stage | Requirements | Design | Tasks |
|---|---|---|---|
| Autopsy | `.kiro/specs/autopsy/requirements.md` | `.kiro/specs/autopsy/design.md` | `.kiro/specs/autopsy/tasks.md` |
| Rite | `.kiro/specs/rite/requirements.md` | `.kiro/specs/rite/design.md` | `.kiro/specs/rite/tasks.md` |
| Report | `.kiro/specs/report/requirements.md` | `.kiro/specs/report/design.md` | `.kiro/specs/report/tasks.md` |

### Steering (`.kiro/steering/`)

- `.kiro/steering/product.md` — product rules: never push without approval,
  smallest-change principle, honest reports, no secrets in code or logs,
  property-based tests for every planner function.
- `.kiro/steering/tech.md` — stack rules: TypeScript, Node 22, Vitest +
  fast-check, minimal dependencies.

### Hooks (`.kiro/hooks/`)

Two `postToolUse` hooks fire automatically on file saves:

- `.kiro/hooks/run-tests-on-src-save.json` — runs `npm test` whenever any
  file under `src/` is written.
- `.kiro/hooks/run-report-tests-on-save.json` — runs
  `npm test -- src/report` whenever any file under `src/report/` is written.

### MCP (`.kiro/settings/mcp.json`)

The GitHub MCP server (`ghcr.io/github/github-mcp-server`) is configured with
`GITHUB_READ_ONLY=1`. It was used during development for repo metadata lookups
and PR draft research. No write operations were performed via MCP.

---

## Deployment

### Dockerfile

Multi-stage build using `node:22-slim`:

1. **Build stage**: runs `npm ci --ignore-scripts`, copies source, runs
   `npm run build`.
2. **Runtime stage**: copies compiled `dist/` and production dependencies only
   (`npm ci --omit=dev --ignore-scripts`). Runs as non-root user `necromancer`
   (uid/gid 1001). Exposes `PORT` (default 3000). The health check hits
   `/health` using an inline Node `http.get` call — no `curl` or
   `child_process`.

Default `CMD` starts the web viewer (`node dist/server.js`). The CLI is
accessible by overriding the entrypoint.

### Render (`render.yaml`)

The live viewer is deployed on Render from this repository using the Blueprint in
`render.yaml`: Docker runtime, the `Dockerfile` above, free plan, health check at
`/health`. The free plan sleeps when idle, so the first request can be slow.
`railway.json` is kept as an alternative with the same Dockerfile and health check.

Live viewer: https://necromancer-nyc7.onrender.com/ (read-only; it serves pre-generated reports and never runs a repository).

---

## Testing

```
npm test          # run all tests once (Vitest)
npm run test:watch
npm run test:coverage
npx tsc --noEmit  # type-check only
```

Test files:

| Area | Files |
|---|---|
| Autopsy | `src/autopsy/*.test.ts`, `src/autopsy/clone.hardening.test.ts`, `src/autopsy/audit.property.test.ts` |
| Rite | `src/rite/runner.test.ts`, `src/rite/planner.test.ts`, `src/rite/planner.property.test.ts` |
| Report | `src/report/render.test.ts`, `src/report/verdict.property.test.ts` |
| Sandbox runner | `src/sandbox/runner.test.ts` |
| Sandbox wiring | `src/sandbox/pipeline.sandbox.test.ts` |
| Web server | `src/server.test.ts` |
| Integration | `test/integration.test.ts` |

Property-based tests use [fast-check](https://github.com/dubzzz/fast-check)
to verify invariants such as: upgrade plans never touch locked packages, the
budget cap is never exceeded, and redaction is idempotent.

---

## Limitations

- **Node.js only.** Stack detection returns `unsupported` for anything that
  lacks a `package.json`.

- **Public GitHub repos only.** The URL validator rejects anything that is not
  `https://github.com/<owner>/<repo>`. Private repos and other hosts are out
  of scope.

- **No automatic push or PR.** The PR body and patch draft are written as local
  files; nothing is committed or pushed without user action.

- **Rate limiting.** No rate-limiting is implemented on the web viewer or the
  CLI. [TODO]

- **Demo repos.** Pre-resurrected demo reports can be placed in
  `site/reports/` and served by the web viewer. No demo repos are bundled in
  this repository. [TODO]

- **applyUpgrade modifies the host filesystem even in sandbox mode.** The
  `npm install <pkg>@<version>` step that writes `package.json` and the
  lock file must run where those files live — on the host clone. It does
  run with `--ignore-scripts` and with strict package-name/semver validation,
  and in sandbox mode it is routed through the sandbox executor so it runs
  inside Docker with bridge-only network access. User-level and global npm
  config are ignored (`npm_config_userconfig=/nonexistent/user.npmrc`,
  `npm_config_globalconfig=/nonexistent/global.npmrc`), but a project-level `.npmrc` in the
  target repo is still read by npm and can change the registry; that is a
  known limitation.
  The subsequent install/build/test verification re-runs always use the
  full sandbox.
