/**
 * Edit validator: the security core of the AI stage.
 *
 * Strict. Anything invalid rejects the WHOLE attempt and nothing is applied. It never
 * sanitizes (no trimming of paths, no stripping of text). It is defence in depth: the
 * sandbox is the control that contains repo code.
 */
import { resolve } from 'node:path';
import { checkRelPath, isTestOrRunnerConfig, resolveRepoFile } from './paths.js';
import type { AiEdit, FsPort } from './types.js';

export const MAX_EDITS = 5;
export const MIN_FIND_CHARS = 8;
export const MAX_TOTAL_REPLACE_CHARS = 4000;
export const MAX_EXPLANATION_CHARS = 400;

/** The replacement text must never contain these. */
export const FORBIDDEN_SUBSTRINGS: readonly string[] = [
  'child_process',
  'eval(',
  'new Function',
  'require("net")',
  "require('net')",
  'fetch(',
];

/** Environment access. Allowed only when the replaced text already had as many. */
const ENV_PATTERNS: readonly RegExp[] = [
  /process\s*\.\s*env\b/g,
  /process\s*\[\s*['"`]env['"`]\s*\]/g,
];

export interface FileChange {
  before: string;
  after: string;
}

export interface ValidatedPlan {
  explanation: string;
  edits: AiEdit[];
  /** Repo-relative path -> content before and after ALL edits to that file. */
  files: Map<string, FileChange>;
}

export type ValidationResult = { ok: true; plan: ValidatedPlan } | { ok: false; reason: string };

export interface ValidationContext {
  fs: FsPort;
  repoRoot: string;
  /** Repo-relative paths whose content was shown to the model in this attempt. */
  shownPaths: ReadonlySet<string>;
}

const reject = (reason: string): ValidationResult => ({ ok: false, reason });

/** Accept raw JSON or a single fenced block. Anything else is not parsed. */
export function parseModelJson(raw: string): { ok: true; value: unknown } | { ok: false; reason: string } {
  let text = raw.trim();
  const fenced = /^```[A-Za-z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(text);
  if (fenced !== null) text = fenced[1]!.trim();
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, reason: 'output is not valid JSON' };
  }
}

function exactKeys(obj: object, keys: readonly string[]): boolean {
  const have = Object.keys(obj).sort();
  const want = [...keys].sort();
  return have.length === want.length && have.every((k, i) => k === want[i]);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Number of (possibly overlapping) occurrences of `needle` in `haystack`. */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(needle, from);
    if (i < 0) return count;
    count++;
    from = i + 1;
    if (count > 1) return count; // only "exactly once" matters
  }
}

function countEnvAccess(text: string): number {
  return ENV_PATTERNS.reduce((n, re) => n + (text.match(re)?.length ?? 0), 0);
}

export async function validateModelOutput(raw: string, ctx: ValidationContext): Promise<ValidationResult> {
  const parsed = parseModelJson(raw);
  if (!parsed.ok) return reject(parsed.reason);
  const top = parsed.value;

  if (!isPlainObject(top)) return reject('top level must be a JSON object');
  if (!exactKeys(top, ['explanation', 'edits'])) {
    return reject('top level must have exactly the keys "explanation" and "edits"');
  }
  const explanation = top['explanation'];
  if (typeof explanation !== 'string') return reject('"explanation" must be a string');
  if (explanation.length > MAX_EXPLANATION_CHARS) {
    return reject(`"explanation" is longer than ${MAX_EXPLANATION_CHARS} characters`);
  }
  const rawEdits = top['edits'];
  if (!Array.isArray(rawEdits)) return reject('"edits" must be an array');
  if (rawEdits.length === 0) return reject('"edits" is empty');
  if (rawEdits.length > MAX_EDITS) return reject(`more than ${MAX_EDITS} edits`);

  // Shape and size checks first, before touching the filesystem.
  const edits: AiEdit[] = [];
  let totalReplace = 0;
  for (const [i, e] of rawEdits.entries()) {
    if (!isPlainObject(e)) return reject(`edit ${i + 1} is not an object`);
    if (!exactKeys(e, ['path', 'find', 'replace'])) {
      return reject(`edit ${i + 1} must have exactly the keys "path", "find" and "replace"`);
    }
    const { path, find, replace } = e;
    if (typeof path !== 'string' || typeof find !== 'string' || typeof replace !== 'string') {
      return reject(`edit ${i + 1}: "path", "find" and "replace" must be strings`);
    }
    if (find.length < MIN_FIND_CHARS) {
      return reject(`edit ${i + 1}: "find" is shorter than ${MIN_FIND_CHARS} characters`);
    }
    if (find === replace) return reject(`edit ${i + 1}: "find" and "replace" are identical`);
    totalReplace += replace.length;
    edits.push({ path, find, replace });
  }
  if (totalReplace > MAX_TOTAL_REPLACE_CHARS) {
    return reject(`total "replace" size is larger than ${MAX_TOTAL_REPLACE_CHARS} characters`);
  }

  const root = resolve(ctx.repoRoot);
  const originals = new Map<string, string>();
  const working = new Map<string, string>();

  for (const [i, edit] of edits.entries()) {
    const n = i + 1;
    const pathProblem = checkRelPath(edit.path);
    if (pathProblem !== undefined) return reject(`edit ${n}: ${pathProblem}`);
    if (isTestOrRunnerConfig(edit.path)) {
      return reject(`edit ${n}: test files and test-runner config must not be edited`);
    }
    if (!ctx.shownPaths.has(edit.path)) {
      return reject(`edit ${n}: ${edit.path} was not shown to the model`);
    }

    if (!working.has(edit.path)) {
      const file = await resolveRepoFile(ctx.fs, root, edit.path);
      if (!file.ok) return reject(`edit ${n}: ${file.reason}`);
      let buf: Buffer;
      try {
        buf = await ctx.fs.readFile(file.abs);
      } catch {
        return reject(`edit ${n}: file cannot be read`);
      }
      const text = buf.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(buf)) {
        return reject(`edit ${n}: file is not valid UTF-8`);
      }
      originals.set(edit.path, text);
      working.set(edit.path, text);
    }

    const content = working.get(edit.path)!;
    const occurrences = countOccurrences(content, edit.find);
    if (occurrences === 0) return reject(`edit ${n}: "find" does not occur in ${edit.path}`);
    if (occurrences > 1) return reject(`edit ${n}: "find" occurs more than once in ${edit.path}`);

    for (const bad of FORBIDDEN_SUBSTRINGS) {
      if (edit.replace.includes(bad)) return reject(`edit ${n}: "replace" contains forbidden text ${JSON.stringify(bad)}`);
    }
    if (countEnvAccess(edit.replace) > countEnvAccess(edit.find)) {
      return reject(`edit ${n}: "replace" adds process.env access`);
    }

    const at = content.indexOf(edit.find);
    // slice, not String.replace: "$" in the replacement must never be interpreted.
    working.set(edit.path, content.slice(0, at) + edit.replace + content.slice(at + edit.find.length));
  }

  const files = new Map<string, FileChange>();
  for (const [path, after] of working) files.set(path, { before: originals.get(path)!, after });
  return { ok: true, plan: { explanation, edits, files } };
}
