/**
 * Model adapters. The stage talks to a ModelPort only.
 *
 * cliModel runs a headless CLI with execa: no shell, the prompt as ONE argv element, a
 * binary allowlist, fixed args that trust no tools (the model can only return text), a
 * timeout, a stdout cap, and it never throws.
 */
import { execa } from 'execa';
import { tmpdir } from 'node:os';
import type { DiagnosticModelPort } from './types.js';

export const MODEL_BINARIES = ['kiro-cli', 'claude'] as const;
export type ModelBinary = (typeof MODEL_BINARIES)[number];

export const MAX_MODEL_STDOUT = 64 * 1024;
/** Well below the Linux per-argument limit (128 KiB). */
export const MAX_PROMPT_CHARS = 100_000;

/**
 * Build the fixed argv for a binary. Throws for a binary outside the allowlist or an
 * unusable prompt. The prompt is exactly one element of the returned array.
 */
export function buildModelArgv(binary: string, prompt: string): string[] {
  if (!(MODEL_BINARIES as readonly string[]).includes(binary)) {
    throw new Error(`Model binary not allowed: ${JSON.stringify(binary)}`);
  }
  if (typeof prompt !== 'string' || prompt.length === 0) {
    throw new Error('Prompt must be a non-empty string');
  }
  if (prompt.includes('\0')) throw new Error('Prompt must not contain NUL');
  if (prompt.length > MAX_PROMPT_CHARS) throw new Error('Prompt is too large');

  if (binary === 'kiro-cli') {
    // `--trust-tools=` with an empty list trusts no tools.
    return ['chat', '--no-interactive', '--trust-tools=', prompt];
  }
  return ['-p', prompt, '--allowedTools', '', '--max-turns', '1'];
}

/** Remove ANSI escape sequences (CSI, OSC and two-character escapes). */
export function stripAnsi(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001B[@-Z\\-_]/g, '');
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode?: number | undefined;
  timedOut: boolean;
}

export type RunFn = (
  file: string,
  args: string[],
  opts: { timeoutMs: number; cwd: string },
) => Promise<RunResult>;

/** Real runner: execa, no shell, stdin closed, output buffer bounded. Never throws. */
export const defaultRun: RunFn = async (file, args, { timeoutMs, cwd }) => {
  try {
    const r = await execa(file, args, {
      shell: false,
      cwd,
      timeout: timeoutMs,
      reject: false,
      stdin: 'ignore',
      maxBuffer: MAX_MODEL_STDOUT,
    });
    return {
      stdout: typeof r.stdout === 'string' ? r.stdout : '',
      stderr: typeof r.stderr === 'string' ? r.stderr : '',
      exitCode: r.exitCode,
      timedOut: r.timedOut === true,
    };
  } catch (err: unknown) {
    const e = err as { timedOut?: unknown; shortMessage?: unknown } | null;
    return {
      stdout: '',
      stderr: typeof e?.shortMessage === 'string' ? e.shortMessage : String(err),
      timedOut: e?.timedOut === true,
    };
  }
};

/**
 * ModelPort backed by a headless CLI. Throws only at construction, for a binary outside
 * the allowlist. complete() never throws: on any failure it returns '' and lastError()
 * says why (timed out, non-zero exit, empty or oversized output).
 */
export function cliModel(
  binary: string,
  run: RunFn = defaultRun,
  cwd: string = tmpdir(),
): DiagnosticModelPort {
  if (!(MODEL_BINARIES as readonly string[]).includes(binary)) {
    throw new Error(`Model binary not allowed: ${JSON.stringify(binary)}`);
  }
  let lastErr: string | undefined;

  return {
    lastError: () => lastErr,
    async complete(prompt, opts) {
      lastErr = undefined;
      try {
        const args = buildModelArgv(binary, prompt);
        const r = await run(binary, args, { timeoutMs: opts.timeoutMs, cwd });
        if (r.timedOut) {
          lastErr = `model timed out after ${opts.timeoutMs}ms`;
          return '';
        }
        // A missing exit code is a failure (security.md).
        if (r.exitCode !== 0) {
          lastErr = `model exited with code ${r.exitCode ?? 'none'}`;
          return '';
        }
        if (r.stdout.length > MAX_MODEL_STDOUT) {
          lastErr = `model output exceeded ${MAX_MODEL_STDOUT} bytes`;
          return '';
        }
        const text = stripAnsi(r.stdout).trim();
        if (text.length === 0) {
          lastErr = 'model returned no output';
          return '';
        }
        return text;
      } catch (err: unknown) {
        lastErr = `model call failed: ${err instanceof Error ? err.message : String(err)}`;
        return '';
      }
    },
  };
}

/**
 * Scripted ModelPort for tests. Each call consumes the next entry; a string is returned,
 * an Error is thrown. The last entry repeats. Records the prompts it was given.
 */
export function fakeModel(script: ReadonlyArray<string | Error>): DiagnosticModelPort & {
  prompts: string[];
} {
  const prompts: string[] = [];
  let i = 0;
  let lastErr: string | undefined;
  return {
    prompts,
    lastError: () => lastErr,
    async complete(prompt) {
      prompts.push(prompt);
      lastErr = undefined;
      const entry = script[Math.min(i, script.length - 1)];
      i++;
      if (entry instanceof Error) throw entry;
      return entry ?? '';
    },
  };
}
