/**
 * Choose the source excerpts shown to the model. Only files inside the repo, never from
 * node_modules, .git or git-ignored paths, and only regular non-symlink source files.
 */
import { posix, resolve } from 'node:path';
import { ALLOWED_EXTENSIONS, checkRelPath, resolveRepoFile } from './paths.js';
import { makeIgnoreMatcher } from './ignore.js';
import type { FsPort } from './types.js';

export const MAX_EXCERPTS = 3;
export const MAX_EXCERPT_LINES = 200;
export const EXCERPT_CONTEXT_LINES = 40;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Where the repo is mounted inside the sandbox container. */
const SANDBOX_MOUNT = '/work';

export interface Excerpt {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  /** True when the line numbers in the failing output were not mapped onto this file. */
  linesUnmapped: boolean;
}

export interface StackRef {
  path: string;
  lines: number[];
}

const REF_RE = /([^\s()'"<>|]+?\.(?:mjs|cjs|jsx|tsx|js|ts)):(\d+)(?::\d+)?/g;

/**
 * Pull `file:line` references out of failing output, in order of first appearance, as
 * repo-relative paths. References outside the repo are dropped. Pure.
 */
export function extractStackRefs(output: string, repoRoot: string): StackRef[] {
  const root = resolve(repoRoot);
  const byPath = new Map<string, number[]>();
  for (const m of output.matchAll(REF_RE)) {
    let p = m[1]!;
    const line = Number(m[2]);
    if (!Number.isSafeInteger(line) || line < 1) continue;
    if (p.startsWith('file://')) p = p.slice('file://'.length);
    let rel: string;
    if (p.startsWith(root + '/')) rel = p.slice(root.length + 1);
    else if (p.startsWith(SANDBOX_MOUNT + '/')) rel = p.slice(SANDBOX_MOUNT.length + 1);
    else if (p.startsWith('/')) continue;
    else rel = p.replace(/^(?:\.\/)+/, '');
    rel = posix.normalize(rel);
    if (rel.startsWith('..') || rel.startsWith('/')) continue;
    const lines = byPath.get(rel) ?? [];
    lines.push(line);
    byPath.set(rel, lines);
  }
  return [...byPath].map(([path, lines]) => ({ path, lines }));
}

const COMPILED_DIRS = new Set(['build', 'dist', 'out', 'lib', 'compiled']);

/** Same-named files under src/ for a path in a compiled-output directory. Pure. */
export function sourceCandidates(rel: string): string[] {
  const segments = rel.split('/');
  if (segments.length < 2 || !COMPILED_DIRS.has(segments[0]!)) return [];
  const rest = segments.slice(1).join('/');
  const stem = rest.slice(0, rest.length - posix.extname(rest).length);
  return ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].map((ext) => `src/${stem}${ext}`);
}

function windowFor(total: number, lines: number[]): { start: number; end: number } {
  const lo = Math.min(...lines);
  const hi = Math.max(...lines);
  let start = Math.max(1, lo - EXCERPT_CONTEXT_LINES);
  let end = Math.min(total, hi + EXCERPT_CONTEXT_LINES);
  if (end - start + 1 > MAX_EXCERPT_LINES) {
    // Too wide: centre on the first named line instead.
    const first = lines[0]!;
    start = Math.max(1, first - EXCERPT_CONTEXT_LINES);
    end = Math.min(total, start + MAX_EXCERPT_LINES - 1);
  }
  return { start, end };
}

/** Read a repo file if every rule allows showing it. Returns its text or undefined. */
async function readShowable(
  fs: FsPort,
  repoRoot: string,
  rel: string,
  isIgnored: (p: string) => boolean,
): Promise<string | undefined> {
  if (checkRelPath(rel) !== undefined) return undefined;
  if (!ALLOWED_EXTENSIONS.includes(posix.extname(rel).toLowerCase())) return undefined;
  if (isIgnored(rel)) return undefined;
  const ok = await resolveRepoFile(fs, repoRoot, rel);
  if (!ok.ok) return undefined;
  try {
    const buf = await fs.readFile(ok.abs);
    if (buf.length > MAX_FILE_BYTES) return undefined;
    return buf.toString('utf8');
  } catch {
    return undefined;
  }
}

/**
 * Select up to MAX_EXCERPTS excerpts from the files named in the failing output.
 * `failingOutput` must be the raw (unredacted) output: redaction rewrites home paths.
 */
export async function selectExcerpts(
  fs: FsPort,
  repoRoot: string,
  failingOutput: string,
): Promise<Excerpt[]> {
  const root = resolve(repoRoot);
  let ignoreText = '';
  try {
    ignoreText = (await fs.readFile(posix.join(root, '.gitignore'))).toString('utf8');
  } catch {
    // no .gitignore
  }
  const isIgnored = makeIgnoreMatcher(ignoreText);

  const out: Excerpt[] = [];
  const seen = new Set<string>();

  for (const ref of extractStackRefs(failingOutput, root)) {
    if (out.length >= MAX_EXCERPTS) break;

    const direct = await readShowable(fs, root, ref.path, isIgnored);
    if (direct !== undefined && !seen.has(ref.path)) {
      seen.add(ref.path);
      const all = direct.split('\n');
      const { start, end } = windowFor(all.length, ref.lines);
      out.push({
        path: ref.path,
        startLine: start,
        endLine: end,
        text: all.slice(start - 1, end).join('\n'),
        linesUnmapped: false,
      });
      continue;
    }

    // The frame is in compiled or ignored output: try the same-named file under src/.
    for (const cand of sourceCandidates(ref.path)) {
      if (seen.has(cand)) continue;
      const text = await readShowable(fs, root, cand, isIgnored);
      if (text === undefined) continue;
      seen.add(cand);
      const all = text.split('\n');
      const end = Math.min(all.length, MAX_EXCERPT_LINES);
      out.push({
        path: cand,
        startLine: 1,
        endLine: end,
        text: all.slice(0, end).join('\n'),
        linesUnmapped: true,
      });
      break;
    }
  }
  return out;
}
