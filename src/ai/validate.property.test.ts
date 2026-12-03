/**
 * Property: whatever path the model sends, an ACCEPTED edit never resolves outside the repo
 * and never targets a forbidden location. The fake filesystem is deliberately permissive
 * (every path exists as a regular file, and the path is "shown"), so only the validator
 * stands between a hostile path and acceptance.
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { resolve, sep, posix } from 'node:path';
import { validateModelOutput } from './validate.ts';
import type { FsPort } from './types.ts';

const ROOT = '/work/repo';
const CONTENT = 'const alpha = 1; // needle_unique_text\n';

const permissiveFs: FsPort = {
  async readFile() {
    return Buffer.from(CONTENT);
  },
  async writeFile() {
    throw new Error('the validator must never write');
  },
  async lstat() {
    return { isFile: true, isSymlink: false };
  },
  async realpath(p) {
    return p;
  },
};

const hostileSegment = fc.constantFrom(
  '..', '.', '', 'src', 'lib', 'node_modules', '.git', '.github', 'a.js', 'b.ts', 'package.json',
  'x.mjs', '%2e%2e', '...', ' ', 'C:', '~', 'index.cjs', 'foo\0bar.js', 'back\\slash.js',
);

const hostilePath = fc.oneof(
  fc.array(hostileSegment, { minLength: 1, maxLength: 6 }).map((s) => s.join('/')),
  fc.array(hostileSegment, { minLength: 1, maxLength: 6 }).map((s) => '/' + s.join('/')),
  fc.string({ maxLength: 40 }),
  fc.string({ maxLength: 20 }).map((s) => `../${s}.js`),
  fc.string({ maxLength: 20 }).map((s) => `${s}/../../x.js`),
);

describe('validateModelOutput property', () => {
  it('no accepted edit ever resolves outside the repo or into a forbidden location', async () => {
    await fc.assert(
      fc.asyncProperty(hostilePath, async (path) => {
        const raw = JSON.stringify({
          explanation: 'x',
          edits: [{ path, find: 'needle_unique_text', replace: 'needle_changed_text' }],
        });
        const r = await validateModelOutput(raw, {
          fs: permissiveFs,
          repoRoot: ROOT,
          shownPaths: new Set([path]),
        });
        if (!r.ok) return;
        for (const accepted of r.plan.edits) {
          const abs = resolve(ROOT, accepted.path);
          expect(abs.startsWith(ROOT + sep)).toBe(true);
          const segments = accepted.path.split('/');
          expect(segments).not.toContain('..');
          expect(segments).not.toContain('node_modules');
          expect(segments).not.toContain('.git');
          expect(segments).not.toContain('.github');
          expect(accepted.path.startsWith('/')).toBe(false);
          expect(accepted.path.includes('\\')).toBe(false);
          expect(accepted.path.includes('\0')).toBe(false);
          expect(posix.normalize(accepted.path)).toBe(accepted.path);
          expect(posix.basename(accepted.path)).not.toBe('package.json');
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('sanity: the permissive setup does accept an ordinary path (the property is not vacuous)', async () => {
    const raw = JSON.stringify({
      explanation: 'x',
      edits: [{ path: 'src/a.js', find: 'needle_unique_text', replace: 'needle_changed_text' }],
    });
    const r = await validateModelOutput(raw, { fs: permissiveFs, repoRoot: ROOT, shownPaths: new Set(['src/a.js']) });
    expect(r.ok).toBe(true);
  });
});
