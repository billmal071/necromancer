/**
 * Path rules shared by the excerpt selector and the edit validator.
 * Syntactic checks are pure; resolveRepoFile adds the filesystem checks.
 */
import { posix, resolve, sep } from 'node:path';
import type { FsPort } from './types.js';

export const ALLOWED_EXTENSIONS: readonly string[] = ['.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx'];

/** Directory names that are never read from or written to, at any depth. */
export const FORBIDDEN_DIRS: ReadonlySet<string> = new Set(['node_modules', '.git', '.github']);

/** File names that are never edited (compared lower-case). */
export const FORBIDDEN_BASENAMES: ReadonlySet<string> = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
]);

const MAX_PATH_LENGTH = 300;

/**
 * Syntactic check for a repo-relative path. Returns a rejection reason, or undefined when
 * the path is acceptable. Does not touch the filesystem.
 */
export function checkRelPath(p: unknown): string | undefined {
  if (typeof p !== 'string' || p.length === 0) return 'path must be a non-empty string';
  if (p.length > MAX_PATH_LENGTH) return 'path is too long';
  if (p.includes('\0')) return 'path contains NUL';
  if (p.includes('\\')) return 'path contains a backslash';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(p)) return 'path contains a control character';
  if (p.startsWith('/')) return 'path must be relative';
  if (/^[A-Za-z]:/.test(p)) return 'path must be relative';
  const segments = p.split('/');
  if (segments.some((s) => s === '..')) return 'path contains ".."';
  if (segments.some((s) => s === '' || s === '.')) return 'path is not normalised';
  if (posix.normalize(p) !== p) return 'path is not normalised';
  if (segments.some((s) => FORBIDDEN_DIRS.has(s.toLowerCase()))) {
    return 'path is under node_modules, .git or .github';
  }
  const base = segments[segments.length - 1]!.toLowerCase();
  if (FORBIDDEN_BASENAMES.has(base)) return `${base} must not be edited`;
  if (!ALLOWED_EXTENSIONS.includes(posix.extname(base))) {
    return `extension not allowed (allowed: ${ALLOWED_EXTENSIONS.join(' ')})`;
  }
  return undefined;
}

const TEST_DIRS = new Set(['test', 'tests', '__tests__', '__mocks__', 'spec', 'specs']);

/**
 * True for test files and test-runner config. The test suite is the judge, so the model
 * may not edit it.
 */
export function isTestOrRunnerConfig(p: string): boolean {
  const segments = p.toLowerCase().split('/');
  if (segments.slice(0, -1).some((s) => TEST_DIRS.has(s))) return true;
  const base = segments[segments.length - 1] ?? '';
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(base)) return true;
  return /^(jest|vitest|mocha|karma|playwright|cypress)\.(config|setup)\b/.test(base) || base.startsWith('.mocharc');
}

export type RepoFileCheck = { ok: true; abs: string } | { ok: false; reason: string };

/**
 * Filesystem checks for a path that already passed checkRelPath: it resolves inside the
 * repo, exists, is a regular file, is not a symlink, and its real path is inside the real
 * repo root (so a symlinked directory cannot lead out).
 */
export async function resolveRepoFile(fs: FsPort, repoRoot: string, rel: string): Promise<RepoFileCheck> {
  const root = resolve(repoRoot);
  const abs = resolve(root, rel);
  if (!abs.startsWith(root + sep)) return { ok: false, reason: 'path resolves outside the repo' };
  const st = await fs.lstat(abs);
  if (st === null) return { ok: false, reason: 'file does not exist' };
  if (st.isSymlink) return { ok: false, reason: 'file is a symlink' };
  if (!st.isFile) return { ok: false, reason: 'not a regular file' };
  const realRoot = await fs.realpath(root);
  const realAbs = await fs.realpath(abs);
  if (realRoot === null || realAbs === null) return { ok: false, reason: 'path cannot be resolved' };
  if (!realAbs.startsWith(realRoot + sep)) return { ok: false, reason: 'real path is outside the repo' };
  return { ok: true, abs };
}
