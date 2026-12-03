# AI repair – Tasks

A task is ticked only when it has code AND tests. Tests were written but NOT run in the
authoring session (no shell available), so ticks mean "code and tests exist", and the
first `npm test` / `npx tsc --noEmit` may still find failures.

## T-1 Types and ports
- [x] `src/ai/types.ts` (`ModelPort`, `FsPort`, `AiEdit`, result types). Exercised by the tests below.

## T-2 Model adapters
- [x] `src/ai/model.ts`: `buildModelArgv`, `stripAnsi`, `cliModel`, `fakeModel`.
- [x] `src/ai/model.test.ts`: allowlist, argv per binary, prompt as one element, no shell, 64 KB cap, ANSI strip, never throws.

## T-3 Paths, ignore, excerpts
- [x] `src/ai/paths.ts`, `src/ai/ignore.ts`, `src/ai/excerpts.ts`, `src/ai/fs.ts`.
- [x] `src/ai/excerpts.test.ts`: stack parsing, ignored/node_modules/outside-repo excluded, max 3 files, 200-line cap, `build/` to `src/` mapping.

## T-4 Prompt builder
- [x] `src/ai/prompt.ts`.
- [x] `src/ai/prompt.test.ts`: untrusted-data wording, JSON contract, 6 KB cap, redaction, marker defanging.

## T-5 Edit validator
- [x] `src/ai/validate.ts`.
- [x] `src/ai/validate.test.ts`: accepts a good edit, rejects each bad class.
- [x] `src/ai/validate.property.test.ts`: no accepted edit resolves outside the repo.

## T-6 Diff
- [x] `src/ai/diff.ts` and `src/ai/diff.test.ts`.

## T-7 Repair loop
- [x] `src/ai/repair.ts`.
- [x] `src/ai/repair.test.ts`: keeps improving, restores worsening byte for byte, stops at max, model errors count, never runs without sandbox, skips when green.

## T-8 Report
- [x] `src/report/render.ts`, `writer.ts`, `types.ts`, `patch.ts` (AI section, verdict wording, `ai.patch`, `patch.diff` exclusion).
- [x] `src/report/ai.render.test.ts`.

## T-9 CLI
- [x] `src/cli-core.ts`: `--ai`, `--ai-model`, `--ai-attempts`, usage, fail-closed message.
- [x] `src/cli.ai.test.ts`.

## T-10 Docs
- [x] README section and limits.

## Not done
- [ ] Run `npm test` and `npx tsc --noEmit` (not run in the authoring session).
- [ ] Run the CLI with `--ai --sandbox` against a real repo (ronin) as `security.md` requires before claiming the sandbox integration works. No real run was made.
- [ ] Confirm the exact headless flags of the installed `kiro-cli` and `claude` versions.
