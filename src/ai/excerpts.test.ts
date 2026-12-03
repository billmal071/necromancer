import { describe, it, expect } from 'vitest';
import { extractStackRefs, selectExcerpts, sourceCandidates } from './excerpts.ts';
import { makeIgnoreMatcher } from './ignore.ts';
import { makeMemFs } from './memfs.testutil.ts';

const ROOT = '/repo';
const lines = (n: number, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n');

describe('makeIgnoreMatcher', () => {
  const ignored = makeIgnoreMatcher('# comment\nbuild/\n/dist\n*.log\n!keep.js\ncoverage\nsrc/gen/**\n');

  it('ignores directories, anchored paths and globs', () => {
    expect(ignored('build/program.js')).toBe(true);
    expect(ignored('packages/a/build/x.js')).toBe(true);
    expect(ignored('dist/x.js')).toBe(true);
    expect(ignored('lib/dist/x.js')).toBe(false); // anchored
    expect(ignored('debug.log')).toBe(true);
    expect(ignored('coverage/lcov.js')).toBe(true);
    expect(ignored('src/gen/a/b.ts')).toBe(true);
  });

  it('does not treat a file named like a directory-only rule as ignored', () => {
    expect(makeIgnoreMatcher('build/')('build')).toBe(false);
  });

  it('always ignores node_modules and .git', () => {
    const none = makeIgnoreMatcher('');
    expect(none('node_modules/x/index.js')).toBe(true);
    expect(none('a/.git/hooks.js')).toBe(true);
    expect(none('src/index.js')).toBe(false);
  });

  it('skips negations (which can only ignore more)', () => {
    expect(makeIgnoreMatcher('*.js\n!keep.js')('keep.js')).toBe(true);
  });
});

describe('extractStackRefs', () => {
  it('reads file:line refs, maps /work and the repo root to relative paths, drops outside paths', () => {
    const out = [
      "TypeError [ERR_INVALID_ARG_TYPE]: The \"path\" argument must be of type string. Received undefined",
      '    at basename (node:path:1:1)',
      '    at new Program (/work/build/program.js:39:17)',
      '    at Object.<anonymous> (/repo/src/cli.ts:12:3)',
      '    at Module._compile (/usr/lib/node/loader.js:100:1)',
      '    at file:///work/src/a.mjs:7:1',
      '    at ./lib/rel.js:5:2',
      '    at /work/../etc/x.js:1:1',
      '    at /work/build/program.js:41:9',
    ].join('\n');
    const refs = extractStackRefs(out, ROOT);
    expect(refs.map((r) => r.path)).toEqual(['build/program.js', 'src/cli.ts', 'src/a.mjs', 'lib/rel.js']);
    expect(refs[0]!.lines).toEqual([39, 41]);
  });
});

describe('sourceCandidates', () => {
  it('maps compiled output to src/ and nothing else', () => {
    expect(sourceCandidates('build/program.js')[0]).toBe('src/program.ts');
    expect(sourceCandidates('dist/a/b.js')).toContain('src/a/b.tsx');
    expect(sourceCandidates('src/program.js')).toEqual([]);
    expect(sourceCandidates('program.js')).toEqual([]);
  });
});

describe('selectExcerpts', () => {
  it('shows a +-40 line window around the cited line', async () => {
    const fs = makeMemFs({ '/repo/src/a.js': lines(500) });
    const ex = await selectExcerpts(fs, ROOT, 'at f (/work/src/a.js:100:1)');
    expect(ex).toHaveLength(1);
    expect(ex[0]).toMatchObject({ path: 'src/a.js', startLine: 60, endLine: 140, linesUnmapped: false });
    expect(ex[0]!.text.split('\n')[0]).toBe('line 60');
  });

  it('caps an excerpt at 200 lines when the cited lines are far apart', async () => {
    const fs = makeMemFs({ '/repo/src/a.js': lines(1000) });
    const ex = await selectExcerpts(fs, ROOT, 'at x (/work/src/a.js:100:1)\nat y (/work/src/a.js:900:1)');
    expect(ex[0]!.endLine - ex[0]!.startLine + 1).toBeLessThanOrEqual(200);
    expect(ex[0]!.text.split('\n').length).toBeLessThanOrEqual(200);
  });

  it('shows at most 3 files', async () => {
    const files: Record<string, string> = {};
    for (const n of ['a', 'b', 'c', 'd', 'e']) files[`/repo/src/${n}.js`] = lines(10);
    const out = ['a', 'b', 'c', 'd', 'e'].map((n) => `at f (/work/src/${n}.js:3:1)`).join('\n');
    const ex = await selectExcerpts(makeMemFs(files), ROOT, out);
    expect(ex.map((e) => e.path)).toEqual(['src/a.js', 'src/b.js', 'src/c.js']);
  });

  it('never shows node_modules, .git, ignored, outside-repo, symlinked or non-source files', async () => {
    const fs = makeMemFs({
      '/repo/.gitignore': 'secret.js\n',
      '/repo/node_modules/dep/index.js': 'x',
      '/repo/.git/hook.js': 'x',
      '/repo/secret.js': 'x',
      '/repo/src/real.js': lines(10),
      '/repo/src/data.json': '{}',
      '/outside/x.js': 'x',
    });
    fs.symlinks.set('/repo/src/link.js', '/outside/x.js');
    const out = [
      'at a (/work/node_modules/dep/index.js:1:1)',
      'at b (/work/.git/hook.js:1:1)',
      'at c (/work/secret.js:1:1)',
      'at d (/work/src/link.js:1:1)',
      'at e (/work/src/data.json:1:1)',
      'at f (/outside/x.js:1:1)',
      'at g (/work/src/real.js:2:1)',
    ].join('\n');
    const ex = await selectExcerpts(fs, ROOT, out);
    expect(ex.map((e) => e.path)).toEqual(['src/real.js']);
  });

  it('does not follow a symlinked directory out of the repo', async () => {
    const fs = makeMemFs({ '/outside/x.js': 'secret' });
    fs.dirLinks.set('/repo/linked', '/outside');
    const ex = await selectExcerpts(fs, ROOT, 'at a (/work/linked/x.js:1:1)');
    expect(ex).toEqual([]);
  });

  it('falls back from ignored compiled output to the same-named file under src/, unmapped', async () => {
    const fs = makeMemFs({
      '/repo/.gitignore': 'build/\n',
      '/repo/build/program.js': 'compiled',
      '/repo/src/program.ts': lines(300, 'ts'),
    });
    const ex = await selectExcerpts(fs, ROOT, 'at new Program (/work/build/program.js:39:17)');
    expect(ex).toHaveLength(1);
    expect(ex[0]).toMatchObject({ path: 'src/program.ts', startLine: 1, endLine: 200, linesUnmapped: true });
  });

  it('returns nothing when no cited file can be shown', async () => {
    expect(await selectExcerpts(makeMemFs(), ROOT, 'at x (/work/src/none.js:1:1)')).toEqual([]);
  });
});
