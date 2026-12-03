/**
 * src/cli-core.ts
 *
 * Testable core of the necromancer CLI. src/cli.ts is a thin entry point that calls
 * runCli with the real dependencies; tests call it with fakes.
 *
 * Exit codes returned by runCli:
 *   0 — resurrected, or already healthy (build and tests green)
 *   1 — partial, still-dead, bad arguments, invalid URL, Docker missing with --sandbox, or error
 */
import { isValidGithubUrl, runAutopsy } from './autopsy/index.js';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve as resolvePath } from 'node:path';
import { runRite } from './rite/index.js';
import { writeReport } from './report/index.js';
import { checkDockerAvailable, makeSandboxExecutor } from './sandbox/index.js';
import { cliModel, runAiRepair, DEFAULT_AI_ATTEMPTS, MAX_AI_ATTEMPTS } from './ai/index.js';
import type { AiRepairResult, ModelPort } from './ai/index.js';
import type { Executor } from './autopsy/index.js';
import { join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';

export const DEFAULT_SANDBOX_IMAGE = 'node:22-slim';

export type AiModelName = 'kiro' | 'claude';
const AI_BINARY: Record<AiModelName, string> = { kiro: 'kiro-cli', claude: 'claude' };

export interface ParsedArgs {
  url: string;
  budget: number;
  sandbox: boolean;
  sandboxImage: string;
  keepSandbox: boolean;
  /** Present only when --ai was passed. The AI stage is off by default. */
  ai?: { model: AiModelName; attempts: number };
}

interface Writer {
  write(text: string): unknown;
}

/** Everything runCli touches outside its own logic. Tests inject fakes. */
export interface CliDeps {
  checkDocker: () => Promise<boolean>;
  makeExecutor: (image: string) => Executor;
  runAutopsy: typeof runAutopsy;
  runRite: typeof runRite;
  writeReport: typeof writeReport;
  /** Build the model adapter for --ai. Only called when --ai is set. */
  makeModel: (model: AiModelName) => ModelPort;
  runAiRepair: typeof runAiRepair;
  mkdir: (path: string) => Promise<unknown>;
  /** Delete the cloned working copy once the report is written. */
  cleanup: (sandboxPath: string) => Promise<void>;
  stdout: Writer;
  stderr: Writer;
}

/**
 * Remove a clone made by the autopsy. Guarded: only a directory named necromancer-* that sits
 * directly in the OS temp dir is ever deleted. Never throws.
 */
export async function removeSandboxDir(sandboxPath: string): Promise<void> {
  try {
    const target = resolvePath(sandboxPath);
    if (!basename(target).startsWith('necromancer-')) return;
    if (dirname(target) !== resolvePath(tmpdir())) return;
    await rm(target, { recursive: true, force: true });
  } catch {
    // best effort
  }
}

export const defaultCliDeps: CliDeps = {
  checkDocker: () => checkDockerAvailable(),
  makeExecutor: (image) => makeSandboxExecutor(image),
  runAutopsy,
  runRite,
  writeReport,
  makeModel: (model) => cliModel(AI_BINARY[model]),
  runAiRepair,
  mkdir: (path) => mkdir(path, { recursive: true }),
  cleanup: removeSandboxDir,
  stdout: process.stdout,
  stderr: process.stderr,
};

/**
 * Parse process.argv-style input (argv[0] = node, argv[1] = script).
 * Returns null on any error after writing the reason to stderr; the caller prints usage.
 * `sandbox` is false unless --sandbox is passed.
 */
export function parseArgs(argv: string[], stderr: Writer = process.stderr): ParsedArgs | null {
  const args = argv.slice(2);

  if (args.length === 0) {
    return null;
  }

  let url = '';
  let budget = 10;
  let sandbox = false;
  let sandboxImage = DEFAULT_SANDBOX_IMAGE;
  let keepSandbox = false;
  let aiOn = false;
  let aiModel: AiModelName = 'kiro';
  let aiAttempts = DEFAULT_AI_ATTEMPTS;
  let aiModelSet = false;
  let aiAttemptsSet = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--ai') {
      aiOn = true;
    } else if (arg === '--ai-model') {
      const val = args[i + 1];
      if (val !== 'kiro' && val !== 'claude') {
        stderr.write(`Error: --ai-model must be kiro or claude\n`);
        return null;
      }
      aiModel = val;
      aiModelSet = true;
      i++;
    } else if (arg === '--ai-attempts') {
      const val = Number(args[i + 1]);
      if (!Number.isInteger(val) || val < 1 || val > MAX_AI_ATTEMPTS) {
        stderr.write(`Error: --ai-attempts must be an integer from 1 to ${MAX_AI_ATTEMPTS}\n`);
        return null;
      }
      aiAttempts = val;
      aiAttemptsSet = true;
      i++;
    } else if (arg === '--budget' || arg === '-b') {
      const val = Number(args[i + 1]);
      if (!Number.isInteger(val) || val < 1) {
        stderr.write(`Error: --budget must be a positive integer\n`);
        return null;
      }
      budget = val;
      i++; // skip next arg
    } else if (arg === '--sandbox') {
      sandbox = true;
    } else if (arg === '--keep-sandbox') {
      keepSandbox = true;
    } else if (arg === '--sandbox-image') {
      const img = args[i + 1];
      if (!img || img.startsWith('-')) {
        stderr.write(`Error: --sandbox-image requires an image argument\n`);
        return null;
      }
      sandboxImage = img;
      i++; // skip next arg
    } else if (!arg.startsWith('-')) {
      url = arg;
    } else {
      stderr.write(`Error: unknown flag: ${arg}\n`);
      return null;
    }
  }

  if (!aiOn && (aiModelSet || aiAttemptsSet)) {
    stderr.write(`Error: --ai-model and --ai-attempts only apply together with --ai\n`);
    return null;
  }

  if (!url) {
    return null;
  }

  return {
    url,
    budget,
    sandbox,
    sandboxImage,
    keepSandbox,
    ...(aiOn ? { ai: { model: aiModel, attempts: aiAttempts } } : {}),
  };
}

export function usage(stderr: Writer = process.stderr): void {
  stderr.write(
    'Usage: necromancer <github-url> [--budget N] [--sandbox] [--sandbox-image IMAGE]\n' +
    '                   [--ai [--ai-model kiro|claude] [--ai-attempts N]]\n' +
    '\n' +
    '  github-url          HTTPS URL of a public GitHub repository\n' +
    '  --budget N          Maximum upgrade steps (default: 10)\n' +
    '  --sandbox           Run install, build, and test inside a Docker container\n' +
    '  --keep-sandbox      Keep the cloned working copy (default: deleted after the report)\n' +
    `  --sandbox-image I   Docker image to use (default: ${DEFAULT_SANDBOX_IMAGE})\n` +
    '  --ai                After the dependency stage, let a language model propose source edits for\n' +
    '                      failures the dependencies cannot fix. Off by default. Requires --sandbox.\n' +
    '                      Kept edits go to ai.patch; review them before use. Nothing is pushed.\n' +
    '  --ai-model M        kiro or claude (default: kiro). Only with --ai.\n' +
    `  --ai-attempts N     Model attempts, 1 to ${MAX_AI_ATTEMPTS} (default: ${DEFAULT_AI_ATTEMPTS}). Only with --ai.\n` +
    '\n' +
    'Output is written to ./out/<repo-slug>/\n',
  );
}

/** Message printed when --ai is requested without --sandbox. Nothing runs. */
export const AI_NEEDS_SANDBOX_CLI_MESSAGE =
  'Error: --ai requires --sandbox. The AI stage re-runs the repository build and tests after editing\n' +
  'its source, and that must happen inside the Docker sandbox. Add --sandbox and try again.\n';

/** Message printed when --sandbox is requested but Docker cannot be used. */
export const DOCKER_MISSING_MESSAGE =
  'Error: --sandbox requires Docker, but Docker is not available on this host.\n' +
  'Make sure Docker is installed and the daemon is running, then try again.\n';

/** Derive a filesystem-safe slug from a GitHub URL. */
export function repoSlug(url: string): string {
  const clean = url.replace(/\.git$/, '');
  const parts = clean.split('/').filter(Boolean);
  // Last two parts: owner/repo
  return parts.slice(-2).join('--');
}

/** Run the whole CLI and return the process exit code. Never throws. */
export async function runCli(argv: string[], deps: CliDeps = defaultCliDeps): Promise<number> {
  const { stdout, stderr } = deps;
  const parsed = parseArgs(argv, stderr);

  if (parsed === null) {
    usage(stderr);
    return 1;
  }

  const { url, budget, sandbox, sandboxImage, keepSandbox } = parsed;

  // Fail closed: the AI stage never runs outside the sandbox. Nothing is cloned or run.
  if (parsed.ai !== undefined && !sandbox) {
    stderr.write(AI_NEEDS_SANDBOX_CLI_MESSAGE);
    return 1;
  }
  // Validate URL early
  if (!isValidGithubUrl(url)) {
    stderr.write(
      `Error: "${url}" is not a valid public GitHub HTTPS URL.\n` +
      'Expected form: https://github.com/<owner>/<repo>\n',
    );
    return 1;
  }

  // Fail closed: if --sandbox is requested but Docker is not available, abort before
  // cloning or running anything. Never fall back to the host.
  if (sandbox) {
    const dockerAvailable = await deps.checkDocker();
    if (!dockerAvailable) {
      stderr.write(DOCKER_MISSING_MESSAGE);
      return 1;
    }
  }

  const slug = repoSlug(url);
  const outDir = resolve(join('out', slug));

  if (sandbox) {
    stdout.write(`\n🔬 Autopsy: ${url} [sandbox: ${sandboxImage}]\n`);
  } else {
    stdout.write(`\n🔬 Autopsy: ${url}\n`);
  }

  let autopsy;
  try {
    // The sandbox executor uses the cwd argument it receives at call time
    // (the actual cloned repo path) as the Docker bind-mount source, so it
    // is safe to construct it before the clone step runs.
    autopsy = await deps.runAutopsy(url, {
      executor: sandbox ? deps.makeExecutor(sandboxImage) : undefined,
    });
  } catch (err) {
    stderr.write(`Error during autopsy: ${String(err)}\n`);
    return 1;
  }

  try {
    stdout.write(`   Status: ${autopsy.status}\n`);
    stdout.write(`\n⚗️  Rite (budget: ${budget} steps)...\n`);

    let rite;
    try {
      rite = await deps.runRite(autopsy, {
        budget: { maxSteps: budget },
        executor: sandbox ? deps.makeExecutor(sandboxImage) : undefined,
      });
    } catch (err) {
      stderr.write(`Error during rite: ${String(err)}\n`);
      return 1;
    }

    stdout.write(`   Status: ${rite.status} (${rite.stepsExecuted.length} step(s) executed)\n`);

    // Optional second stage. Only with --ai (which requires --sandbox, checked above).
    let ai: AiRepairResult | undefined;
    if (parsed.ai !== undefined) {
      stdout.write(`\n🤖 AI repair (${parsed.ai.model}, up to ${parsed.ai.attempts} attempt(s))...\n`);
      try {
        ai = await deps.runAiRepair({
          sandbox,
          repoRoot: autopsy.sandboxPath,
          model: deps.makeModel(parsed.ai.model),
          modelLabel: parsed.ai.model,
          executor: deps.makeExecutor(sandboxImage),
          rite,
          maxAttempts: parsed.ai.attempts,
        });
      } catch (err) {
        stderr.write(`Error during AI repair: ${String(err)}\n`);
        return 1;
      }
      stdout.write(
        ai.status === 'skipped'
          ? `   Skipped: ${ai.skipReason ?? 'no reason recorded'}\n`
          : `   Ran ${ai.attempts.length} attempt(s), ${ai.keptCount} kept\n`,
      );
    }

    stdout.write(`\n📄 Writing report to ${outDir}...\n`);

    let result;
    try {
      await deps.mkdir(outDir);
      result = await deps.writeReport(autopsy, rite, outDir, ai);
    } catch (err) {
      stderr.write(`Error writing report: ${String(err)}\n`);
      return 1;
    }

    // One-line summary
    const ok = result.verdict === 'resurrected' || result.verdict === 'healthy';
    const icon = ok ? '✅' : result.verdict === 'partial' ? '⚠️' : '❌';
    const aiNote = result.aiAssisted === true ? ' (with AI-assisted edits: review ai.patch)' : '';
    stdout.write(`\n${icon} [${result.verdict}]${aiNote} ${slug} — report at ${result.reportPath}\n`);

    return ok ? 0 : 1;
  } finally {
    if (!keepSandbox) await deps.cleanup(autopsy.sandboxPath);
  }
}
