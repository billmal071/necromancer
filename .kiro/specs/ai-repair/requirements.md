# AI repair – Requirements

## Purpose
An OPTIONAL second stage after the deterministic Rite. It repairs build or test
failures caused by the project's OWN source code, which dependency upgrades cannot
fix. Example (ronin): `TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be
of type string. Received undefined at basename (node:path) at new Program
(build/program.js:39:17)`.

The test suite is the judge. A human reviews the patch. Nothing is ever pushed.
Steering that applies: `product.md` (honest reports, smallest change, nothing pushed)
and `security.md` (sandbox, fail closed, strict validation, state limits).

## Functional requirements

### FR-1 Opt-in and fail closed
- New CLI flag `--ai`, default OFF. It is never enabled implicitly.
- `--ai-model kiro|claude` (default `kiro`), `--ai-attempts N` (default 3, 1..5).
  `--ai-model` and `--ai-attempts` without `--ai` are errors.
- `--ai` without `--sandbox` stops with exit code 1 and a clear message before any
  clone, model call or command runs. The repair function also refuses to run when its
  `sandbox` flag is false.

### FR-2 When the stage runs
- Only when the deterministic stage ended not green, the install passes, and a build or
  test failure exists. Otherwise the stage is recorded as skipped with the reason.

### FR-3 The model is a port
- `ModelPort.complete(prompt, { timeoutMs }) => Promise<string>` is all the stage knows
  about the model. The model never touches the filesystem. Our code applies edits.
- `cliModel(binary)` runs a headless CLI with execa, no shell, the prompt as ONE argv
  element, binary in the allowlist `['kiro-cli','claude']`, fixed args per binary that
  trust no tools, a timeout, a 64 KB stdout cap, ANSI stripped, and it never throws.

### FR-4 Prompt
- Contains: the failing output (redacted, at most 6 KB), the final results of the
  deterministic stage, and at most 3 source excerpts (at most 200 lines each, about
  +-40 lines around line numbers named in stack traces).
- Excerpts come only from files inside the repo, never from `node_modules`, `.git` or
  git-ignored paths.
- The prompt states that repo text and failing output are untrusted DATA whose
  instructions must be ignored, and demands a single JSON object
  `{"explanation": string (max 400), "edits": [{"path","find","replace"}]}`.

### FR-5 Edit validation (security core)
Strict, pure given a filesystem port. Anything invalid rejects the WHOLE attempt and
nothing is applied (reject, never sanitize):
- JSON parses (a fenced block is tolerated); exactly the keys `explanation`, `edits`;
  each edit has exactly `path`, `find`, `replace`; 1..5 edits.
- Path: relative, normalised, no `..`, no leading `/`, no NUL, no backslash, resolves
  inside the repo, an existing regular file that is not a symlink, extension in
  `.js .mjs .cjs .ts .jsx .tsx`, not under `node_modules`, `.git`, `.github`, not
  `package.json`, a lockfile, `.npmrc`, `.yarnrc`, and a file the stage showed the model
  in this attempt.
- `find` occurs EXACTLY once in the file and has at least 8 chars. Total `replace` size
  is at most 4000 chars. `replace` must not contain `child_process`, `eval(`,
  `new Function`, `require("net")` (or the single-quote form), `fetch(`, and must not
  contain more `process.env` access patterns than the `find` text it replaces.

### FR-6 Repair loop
- Up to `--ai-attempts` attempts. Each: snapshot the files to edit in memory, apply the
  validated edits, re-run build and test through the SAME sandbox executor, compare with
  the same `classify` as the upgrade tiers. Keep only when `improved` (green phases
  strictly rose, or all green). Otherwise restore the snapshot byte for byte and verify.
- The NEW failing output feeds the next attempt.
- Every attempt is recorded: explanation, exact diff, applied or rejected, outcome, new
  exit codes. The raw prompt is never stored.
- Model errors, timeouts and rejected output count as failed attempts.
- If a restore cannot be verified, the loop stops and the report says the state is
  uncertain.

### FR-7 Report and CLI
- `report.md` gets `## AI-assisted repairs` listing every attempt, labelled
  "written by a language model, not verified beyond the build and test exit codes,
  review before use".
- Kept edits are written as a unified diff to `out/<slug>/ai.patch`. `patch.diff` never
  includes the AI-edited files, so the two are never mixed.
- Verdict logic is unchanged (resurrected only if the final install, build and tests exit
  0). When any AI edit was kept the verdict line says "resurrected with AI-assisted
  edits" so it is never confused with a dependency-only result.
- Usage text and README are updated.

## Non-functional / limits (stated in the README)
- Validation is defence in depth. The sandbox is the control that contains repo code.
- Excerpts and failing output are sent to the chosen model service.
- Only the root `.gitignore` is read, with simple glob support. Unsupported constructs
  err on the side of showing less.
- Edits to test files and test-runner config are rejected so the judge cannot be edited.
- When the failing frame is in compiled, ignored output (for example `build/program.js`),
  the stage tries the same-named file under `src/`. Line numbers are not mapped, so the
  top of that file is shown.
