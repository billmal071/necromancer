# AI repair – Design

## Modules (`src/ai/`)

| File | Role |
|---|---|
| `types.ts` | `ModelPort`, `FsPort`, `AiEdit`, result types |
| `model.ts` | `buildModelArgv`, `stripAnsi`, `cliModel`, `fakeModel` |
| `fs.ts` | `nodeFs` (the real `FsPort`) |
| `paths.ts` | syntactic path checks, `resolveRepoFile` (regular file, no symlink, inside repo) |
| `ignore.ts` | minimal root `.gitignore` matcher |
| `excerpts.ts` | stack-trace references to at most 3 safe excerpts |
| `prompt.ts` | pure prompt builder, output truncation, deterministic-stage summary |
| `validate.ts` | strict edit validator (security core) |
| `diff.ts` | unified diff (no git, no shell) |
| `repair.ts` | `runAiRepair` loop |
| `memfs.testutil.ts` | in-memory `FsPort` for tests (excluded from the build) |

## Data flow
```
CLI --ai --sandbox
  runAutopsy -> runRite (deterministic, unchanged)
  runAiRepair({ sandbox, model, executor, rite, repoRoot, maxAttempts })
     guards: sandbox? rite not green? install ok? failing build/test?
     loop n = 1..maxAttempts
        selectExcerpts(output)  -> prompt (pure) -> model.complete
        validateModelOutput(raw, shown files)   reject => record, next attempt
        snapshot (Buffers) -> write edits -> runBuild + runTests (same executor)
        classify(before, after): improved => keep, else restore + verify
  writeReport(autopsy, rite, outDir, ai) -> report.md, patch.diff, pr-body.md, ai.patch
```

## Key decisions
- `ModelPort.complete` returns a string as specified. `cliModel` never throws and returns
  `''` on failure, exposing the reason through `lastError()` (`DiagnosticModelPort`). The
  loop also catches a throwing port, so both count as a failed attempt.
- Install is run once at the start of the stage (a restore after an upgrade can leave
  `node_modules` stale) and is not re-run per attempt: edits touch source only. Its exit
  code is part of the phase comparison.
- `classify` from `src/rite/tiers.ts` is reused so "improved" has one definition.
- Edits are applied with `slice`, not `String.replace`, so `$` in replacement text is
  never interpreted. Several edits to one file are validated against the progressively
  edited content, so uniqueness holds at apply time.
- Files must round-trip through UTF-8 unchanged, otherwise edits to them are rejected.
  Snapshots are Buffers, so a restore is byte for byte.
- The model runs with cwd = OS temp dir (not the repo) so repo files cannot configure it.
- `patch.diff` excludes AI-edited paths (`git diff HEAD -- . ':(exclude,literal)path'`).
- Verdict: `deriveVerdict(rite, ai?)`. All-green final state with AI edits is
  `resurrected`, and the verdict line carries the AI wording.

## Threat notes
- Prompt injection from repo text: the prompt says it is data, but the control is the
  validator plus the sandbox plus the test judge, not the prompt.
- The model gets no tools (`--trust-tools=` for kiro-cli, `--allowedTools ''` for claude).
- The forbidden-substring list is defence in depth and can be bypassed by string
  construction. The sandbox (no network at build/test, read-only root, dropped caps)
  is what contains the code.
