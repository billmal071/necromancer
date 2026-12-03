import { describe, it, expect } from 'vitest';
import { validateModelOutput, FORBIDDEN_SUBSTRINGS, type ValidationResult } from './validate.ts';
import { makeMemFs, type MemFs } from './memfs.testutil.ts';

const ROOT = '/repo';
const SRC = [
  "import { basename } from 'node:path';",
  'export class Program {',
  '  constructor(argv) {',
  '    this.name = basename(argv[1]);',
  '  }',
  '}',
  '',
].join('\n');

function setup(extra: Record<string, string> = {}): { fs: MemFs; shown: Set<string> } {
  const fs = makeMemFs({
    '/repo/src/program.js': SRC,
    '/repo/src/other.js': 'const value = compute(1, 2);\nconst again = compute(1, 2);\n',
    '/repo/package.json': '{"name":"x"}',
    '/repo/package-lock.json': '{}',
    '/repo/yarn.lock': '',
    '/repo/node_modules/dep/index.js': 'module.exports = function dependency() {};',
    '/repo/.github/workflows/ci.js': 'const ci = true; // workflow',
    '/repo/src/unseen.js': 'const hidden = "unseen value";',
    '/repo/test/program.test.js': 'expect(program()).toBe(1);',
    '/repo/src/program.test.js': 'expect(program()).toBe(2);',
    ...extra,
  });
  return { fs, shown: new Set(['src/program.js', 'src/other.js']) };
}

const json = (edits: unknown, explanation: unknown = 'fix it') => JSON.stringify({ explanation, edits });
const edit = (over: Record<string, unknown> = {}) => ({
  path: 'src/program.js',
  find: 'basename(argv[1])',
  replace: "basename(argv[1] ?? '')",
  ...over,
});

async function run(raw: string, ctx = setup()): Promise<ValidationResult> {
  return validateModelOutput(raw, { fs: ctx.fs, repoRoot: ROOT, shownPaths: ctx.shown });
}

async function expectRejected(raw: string, re: RegExp, ctx = setup()) {
  const r = await run(raw, ctx);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.reason).toMatch(re);
}

describe('validateModelOutput: accepts', () => {
  it('a good edit, and computes the file after the edit', async () => {
    const r = await run(json([edit()]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.plan.explanation).toBe('fix it');
      expect(r.plan.files.get('src/program.js')!.after).toContain("basename(argv[1] ?? '')");
      expect(r.plan.files.get('src/program.js')!.before).toBe(SRC);
    }
  });

  it('a fenced code block', async () => {
    const r = await run('```json\n' + json([edit()]) + '\n```');
    expect(r.ok).toBe(true);
  });

  it('several edits to one file, validated against the progressively edited text', async () => {
    const r = await run(json([
      edit(),
      edit({ find: 'export class Program {', replace: 'export class Program2 {' }),
    ]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.plan.files.get('src/program.js')!.after).toContain('Program2');
  });

  it('does not interpret $ patterns in the replacement text', async () => {
    const r = await run(json([edit({ replace: "basename('$&$1$$')" })]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.plan.files.get('src/program.js')!.after).toContain("basename('$&$1$$')");
  });

  it('process.env in the replacement when the replaced text already had it', async () => {
    const ctx = setup({ '/repo/src/env.js': 'const home = process.env.HOME || "";\n' });
    ctx.shown.add('src/env.js');
    const r = await run(json([{ path: 'src/env.js', find: 'process.env.HOME || ""', replace: 'process.env.HOME || "/"' }]), ctx);
    expect(r.ok).toBe(true);
  });
});

describe('validateModelOutput: rejects', () => {
  it('bad JSON, prose around JSON, non-object top level', async () => {
    await expectRejected('not json', /not valid JSON/);
    await expectRejected('Here you go: ' + json([edit()]), /not valid JSON/);
    await expectRejected('[]', /JSON object/);
    await expectRejected('null', /JSON object/);
  });

  it('extra or missing keys at the top level and in an edit', async () => {
    await expectRejected(JSON.stringify({ explanation: 'x', edits: [edit()], extra: 1 }), /exactly the keys/);
    await expectRejected(JSON.stringify({ edits: [edit()] }), /exactly the keys/);
    await expectRejected(json([{ ...edit(), note: 'hi' }]), /exactly the keys/);
    await expectRejected(json([{ path: 'src/program.js', find: 'basename(argv[1])' }]), /exactly the keys/);
  });

  it('wrong types, empty and oversized explanation, empty edits, more than 5 edits', async () => {
    await expectRejected(json([edit({ find: 5 })]), /must be strings/);
    await expectRejected(json([edit()], 5), /explanation/);
    await expectRejected(json([edit()], 'x'.repeat(401)), /explanation/);
    await expectRejected(json([]), /empty/);
    await expectRejected(json('nope'), /array/);
    await expectRejected(json(Array.from({ length: 6 }, () => edit())), /more than 5/);
  });

  it('path traversal, absolute, backslash, NUL, drive letters, non-normalised paths', async () => {
    for (const path of [
      '../outside.js', 'src/../../outside.js', '/repo/src/program.js', '/etc/passwd.js',
      'src\\program.js', 'src/program.js\0.txt', 'C:/x.js', './src/program.js', 'src//program.js',
      'src/./program.js', '', 'src/program.js/',
    ]) {
      await expectRejected(json([edit({ path })]), /path/);
    }
  });

  it('a symlink, also when it points inside the repo', async () => {
    const ctx = setup();
    ctx.fs.symlinks.set('/repo/src/link.js', '/repo/src/program.js');
    ctx.shown.add('src/link.js');
    await expectRejected(json([edit({ path: 'src/link.js' })]), /symlink/, ctx);
  });

  it('a file reached through a symlinked directory that leaves the repo', async () => {
    const ctx = setup({ '/outside/evil.js': 'const target = "outside the repo";' });
    ctx.fs.dirLinks.set('/repo/src/linked', '/outside');
    ctx.shown.add('src/linked/evil.js');
    await expectRejected(json([edit({ path: 'src/linked/evil.js', find: 'const target', replace: 'const other__' })]), /outside the repo/, ctx);
  });

  it('node_modules, .github, package.json, lockfiles, .npmrc and .yarnrc', async () => {
    const ctx = setup({ '/repo/.npmrc': 'registry=x', '/repo/.yarnrc': 'x', '/repo/src/.npmrc': 'x' });
    for (const p of ['node_modules/dep/index.js', '.github/workflows/ci.js', 'package.json', 'package-lock.json', 'yarn.lock', '.npmrc', '.yarnrc', 'src/.npmrc', 'pnpm-lock.yaml']) {
      ctx.shown.add(p);
      await expectRejected(json([edit({ path: p, find: 'anything long' })]), /path|must not be edited|extension|node_modules/, ctx);
    }
  });

  it('a disallowed extension', async () => {
    const ctx = setup({ '/repo/src/readme.md': 'text text text', '/repo/src/x.json': '{}' });
    ctx.shown.add('src/readme.md');
    await expectRejected(json([edit({ path: 'src/readme.md' })]), /extension/, ctx);
  });

  it('test files and test-runner config', async () => {
    const ctx = setup({ '/repo/jest.config.js': 'module.exports = {};' });
    for (const p of ['test/program.test.js', 'src/program.test.js', 'jest.config.js']) {
      ctx.shown.add(p);
      await expectRejected(json([edit({ path: p })]), /test/, ctx);
    }
  });

  it('a file that was not shown to the model', async () => {
    await expectRejected(json([edit({ path: 'src/unseen.js', find: 'const hidden' , replace: 'const shown_' })]), /not shown/);
  });

  it('a file that does not exist', async () => {
    const ctx = setup();
    ctx.shown.add('src/ghost.js');
    await expectRejected(json([edit({ path: 'src/ghost.js' })]), /does not exist/, ctx);
  });

  it('find that is not unique, absent, overlapping, or too short', async () => {
    await expectRejected(json([edit({ path: 'src/other.js', find: 'compute(1, 2)', replace: 'compute(2, 3)' })]), /more than once/);
    await expectRejected(json([edit({ find: 'does not appear anywhere' })]), /does not occur/);
    await expectRejected(json([edit({ find: 'short', replace: 'a longer replacement' })]), /shorter than 8/);
    const ctx = setup({ '/repo/src/rep.js': 'aaaaaaaaaaaa' });
    ctx.shown.add('src/rep.js');
    await expectRejected(json([{ path: 'src/rep.js', find: 'aaaaaaaa', replace: 'bbbbbbbb' }]), /more than once/, ctx);
  });

  it('a second edit whose find stopped being unique or present after the first edit', async () => {
    await expectRejected(
      json([edit(), edit({ find: 'basename(argv[1])', replace: 'basename(zzzzzzz)' })]),
      /does not occur|more than once/,
    );
  });

  it('a no-op edit', async () => {
    await expectRejected(json([edit({ replace: 'basename(argv[1])' })]), /identical/);
  });

  it('oversize total replace', async () => {
    await expectRejected(json([edit({ replace: 'x'.repeat(4001) })]), /larger than 4000/);
    expect((await run(json([edit({ replace: 'x'.repeat(4000) })]))).ok).toBe(true);
    // The limit is on the total across edits.
    await expectRejected(
      json([edit({ replace: 'y'.repeat(2500) }), edit({ find: 'export class Program {', replace: 'z'.repeat(1600) })]),
      /larger than 4000/,
    );
  });

  it.each(FORBIDDEN_SUBSTRINGS)('replace text containing %s', async (bad) => {
    await expectRejected(json([edit({ replace: `x(); ${bad} y();` })]), /forbidden/);
  });

  it('process.env access that the replaced text did not have', async () => {
    await expectRejected(json([edit({ replace: 'process.env.SECRET' })]), /process\.env/);
    await expectRejected(json([edit({ replace: "process['env'].TOKEN" })]), /process\.env/);
    await expectRejected(json([edit({ replace: 'process .env.X' })]), /process\.env/);
  });

  it('a forbidden substring is rejected, never sanitized: nothing is written by the validator', async () => {
    const ctx = setup();
    await run(json([edit({ replace: 'eval(1)' })]), ctx);
    expect(ctx.fs.writes).toEqual([]);
    expect(ctx.fs.text('/repo/src/program.js')).toBe(SRC);
  });

  it('a file that is not valid UTF-8', async () => {
    const ctx = setup();
    ctx.fs.set('/repo/src/bin.js', Buffer.from([0x63, 0x6f, 0x6e, 0x73, 0x74, 0x20, 0xff, 0xfe, 0x20, 0x78, 0x78, 0x78, 0x78, 0x78]));
    ctx.shown.add('src/bin.js');
    await expectRejected(json([{ path: 'src/bin.js', find: 'const xyz', replace: 'let xyz__' }]), /UTF-8/, ctx);
  });

  it('rejects the WHOLE attempt when one of several edits is bad', async () => {
    const ctx = setup();
    const r = await run(json([edit(), edit({ path: 'package.json', find: '"name":"x"', replace: '"name":"y"' })]), ctx);
    expect(r.ok).toBe(false);
    expect(ctx.fs.writes).toEqual([]);
  });
});
