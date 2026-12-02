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
import { runRite } from './rite/index.js';
import { writeReport } from './report/index.js';
import { checkDockerAvailable, makeSandboxExecutor } from './sandbox/index.js';
import type { Executor } from './autopsy/index.js';
import { join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';

export const DEFAULT_SANDBOX_IMAGE = 'node:22-slim';

export interface ParsedArgs {
  url: string;
  budget: number;
  sandbox: boolean;
  sandboxImage: string;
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
  mkdir: (path: string) => Promise<unknown>;
  stdout: Writer;
  stderr: Writer;
}

export const defaultCliDeps: CliDeps = {
  checkDocker: () => checkDockerAvailable(),
  makeExecutor: (image) => makeSandboxExecutor(image),
  runAutopsy,
  runRite,
  writeReport,
  mkdir: (path) => mkdir(path, { recursive: true }),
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

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--budget' || arg === '-b') {
      const val = Number(args[i + 1]);
      if (!Number.isInteger(val) || val < 1) {
        stderr.write(`Error: --budget must be a positive integer\n`);
        return null;
      }
      budget = val;
      i++; // skip next arg
    } else if (arg === '--sandbox') {
      sandbox = true;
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

  if (!url) {
    return null;
  }

  return { url, budget, sandbox, sandboxImage };
}

export function usage(stderr: Writer = process.stderr): void {
  stderr.write(
    'Usage: necromancer <github-url> [--budget N] [--sandbox] [--sandbox-image IMAGE]\n' +
    '\n' +
    '  github-url          HTTPS URL of a public GitHub repository\n' +
    '  --budget N          Maximum upgrade steps (default: 10)\n' +
    '  --sandbox           Run install, build, and test inside a Docker container\n' +
    `  --sandbox-image I   Docker image to use (default: ${DEFAULT_SANDBOX_IMAGE})\n` +
    '\n' +
    'Output is written to ./out/<repo-slug>/\n',
  );
}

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

  const { url, budget, sandbox, sandboxImage } = parsed;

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
  stdout.write(`\n📄 Writing report to ${outDir}...\n`);

  let result;
  try {
    await deps.mkdir(outDir);
    result = await deps.writeReport(autopsy, rite, outDir);
  } catch (err) {
    stderr.write(`Error writing report: ${String(err)}\n`);
    return 1;
  }

  // One-line summary
  const ok = result.verdict === 'resurrected' || result.verdict === 'healthy';
  const icon = ok ? '✅' : result.verdict === 'partial' ? '⚠️' : '❌';
  stdout.write(`\n${icon} [${result.verdict}] ${slug} — report at ${result.reportPath}\n`);

  return ok ? 0 : 1;
}
