#!/usr/bin/env node
/**
 * necromancer <github-url> [--budget N] [--sandbox] [--sandbox-image IMAGE]
 *                          [--ai [--ai-model kiro|claude] [--ai-attempts N]]
 *
 * Runs the full pipeline (autopsy → rite → report) for a GitHub repository
 * and writes outputs to ./out/<repo-slug>/.
 *
 * Exit codes:
 *   0 — resurrected, or already healthy (build and tests green)
 *   1 — partial, still-dead, or error
 *
 * The logic lives in cli-core.ts so it can be tested with injected fakes.
 */
import { runCli } from './cli-core.js';

runCli(process.argv).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`Fatal: ${String(err)}\n`);
    process.exitCode = 1;
  },
);
