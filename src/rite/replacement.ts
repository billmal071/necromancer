/**
 * Pure, deterministic helpers for the 'replace' rite step. No I/O.
 */
import { isValidPackageName } from './package-name.js';

/** Words that follow "use" / "replaced by" in prose but are not package names. */
const NOT_A_PACKAGE = new Set([
  'the', 'a', 'an', 'this', 'that', 'it', 'its', 'another', 'other', 'instead', 'latest',
  'newer', 'new', 'version', 'versions', 'package', 'packages', 'something', 'one',
]);

/**
 * Each pattern captures one whitespace-free token. The first pattern that matches decides the
 * result: a later pattern is never tried when an earlier one found a (possibly invalid) token.
 */
const PATTERNS: readonly RegExp[] = [
  /\buse\s+(\S+)\s+instead\b/i,
  /\bplease\s+use\s+(\S+)/i,
  /\breplaced\s+by\s+(\S+)/i,
  /\brenamed\s+to\s+(\S+)/i,
];

/**
 * Remove sentence punctuation and one matching pair of quotes around a token. Unbalanced quotes
 * are left in place so the strict name check rejects the token. Never strips ';', '$', '(' etc.
 */
function trimToken(token: string): string {
  const t = token.replace(/[.,]+$/, '');
  const q = t[0];
  if (t.length >= 2 && (q === '"' || q === "'" || q === '`') && t.endsWith(q)) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Extract the replacement package name from an npm deprecation message such as
 * "uglifyjs is deprecated - use uglify-js instead.".
 *
 * Returns the name only when it passes the strict package-name check, differs from
 * `currentName`, and is not an ordinary word. Otherwise undefined.
 */
export function parseReplacement(
  deprecatedMessage: string,
  currentName: string,
): string | undefined {
  if (typeof deprecatedMessage !== 'string' || deprecatedMessage.length === 0) return undefined;
  for (const pattern of PATTERNS) {
    const m = pattern.exec(deprecatedMessage);
    if (m === null) continue;
    const candidate = trimToken(m[1] ?? '');
    if (!isValidPackageName(candidate)) return undefined;
    if (candidate === currentName) return undefined;
    if (NOT_A_PACKAGE.has(candidate)) return undefined;
    return candidate;
  }
  return undefined;
}

/** Package names that appear in node_modules paths: node_modules/<name>/ or node_modules/@scope/name/. */
const NODE_MODULES_PATH = /node_modules\/((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)\//g;

/** Most culprits examined per run. Each costs one registry lookup. */
export const MAX_CULPRITS = 3;

/**
 * Names of direct dependencies or devDependencies that appear in node_modules paths of failing
 * output, de-duplicated, in order of first appearance, at most MAX_CULPRITS.
 */
export function culpritPackages(
  output: string,
  directDeps: ReadonlySet<string> | readonly string[],
): string[] {
  if (typeof output !== 'string' || output.length === 0) return [];
  const direct: ReadonlySet<string> = directDeps instanceof Set ? directDeps : new Set(directDeps);
  const found: string[] = [];
  for (const m of output.matchAll(NODE_MODULES_PATH)) {
    const name = m[1];
    if (name === undefined || !isValidPackageName(name)) continue;
    if (!direct.has(name) || found.includes(name)) continue;
    found.push(name);
    if (found.length >= MAX_CULPRITS) break;
  }
  return found;
}
