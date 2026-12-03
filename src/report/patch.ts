import { execa } from 'execa';
import { checkRelPath } from '../ai/paths.js';

const GIT_DIFF_TIMEOUT_MS = 10_000;

/**
 * Collect the git diff of the sandbox after the rite.
 * Returns the raw diff text, or '' if the command fails or times out.
 * Never throws.
 *
 * `excludePaths` are repo-relative files left out of the diff (the AI-edited files, which
 * are reported separately in ai.patch so the two are never mixed). Each is re-validated and
 * passed as a literal pathspec; an invalid one is ignored.
 */
export async function collectPatch(sandboxPath: string, excludePaths: readonly string[] = []): Promise<string> {
  if (!sandboxPath) return '';
  const excludes = excludePaths
    .filter((p) => checkRelPath(p) === undefined)
    .map((p) => `:(exclude,literal)${p}`);
  const args = ['-C', sandboxPath, 'diff', 'HEAD'];
  if (excludes.length > 0) args.push('--', '.', ...excludes);
  try {
    const result = await execa('git', args, {
      timeout: GIT_DIFF_TIMEOUT_MS,
      reject: false,
    });
    return result.stdout ?? '';
  } catch {
    return '';
  }
}
