import { describe, it, expect } from 'vitest';
import { runAiRepair, AI_NEEDS_SANDBOX_REASON, type RepairOptions } from './repair.ts';
import { fakeModel } from './model.ts';
import { makeMemFs, type MemFs } from './memfs.testutil.ts';
import type { Executor, StepResult } from '../autopsy/types.ts';
import type { RiteResult } from '../rite/types.ts';
import type { DiagnosticModelPort } from './types.ts';

const ROOT = '/repo';
const FILE = '/repo/src/program.js';
// CRLF and trailing spaces: a restore must give these bytes back exactly.
const ORIG =
  "import { basename } from 'node:path';\r\n" +
  'export class Program {\r\n' +
  '  constructor(argv) {\r\n' +
  '    this.name = basename(argv[1]);  \r\n' +
  '  }\r\n' +
  '}\r\n';
const FIND = 'this.name = basename(argv[1]);';
const FAIL_OUT = 'TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string\n    at new Program (/work/src/program.js:4:5)';

const rite = (over: Partial<RiteResult> = {}): RiteResult => ({
  sandboxPath: ROOT,
  stepsPlanned: [],
  stepsExecuted: [],
  status: 'budget-exhausted',
  finalBuildStatus: 'build-failed',
  durationMs: 1,
  ...over,
});

const res = (exitCode: number, stderr = ''): StepResult => ({
  command: 'x', exitCode, stdout: '', stderr, durationMs: 1,
});

interface Rig {
  fs: MemFs;
  calls: string[];
  executor: Executor;
}

/** A fake sandbox executor whose build/test results depend on the file content. */
function rig(opts: {
  baseline?: { build: number; test: number };
  files?: Record<string, string>;
  installExit?: number;
  onBroken?: (fs: MemFs) => void;
} = {}): Rig {
  const fs = makeMemFs({ [FILE]: ORIG, ...(opts.files ?? {}) });
  const base = opts.baseline ?? { build: 1, test: 1 };
  const calls: string[] = [];
  const judge = (): { build: number; test: number; err: string } => {
    const t = fs.text(FILE) ?? '';
    if (t.includes('FIXED')) return { build: 0, test: 0, err: '' };
    if (t.includes('PARTIAL')) return { build: 0, test: 1, err: 'NEW OUTPUT: test failed\n    at x (/work/src/program.js:4:5)' };
    if (t.includes('BROKEN')) {
      opts.onBroken?.(fs);
      return { build: 1, test: 1, err: FAIL_OUT };
    }
    return { ...base, err: FAIL_OUT };
  };
  const executor: Executor = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (args[0] === 'install') return res(opts.installExit ?? 0);
    const j = judge();
    if (args[0] === 'run' && args[1] === 'build') return res(j.build, j.build === 0 ? '' : j.err);
    if (args[0] === 'run' && args[1] === 'test') return res(j.test, j.test === 0 ? '' : j.err);
    return res(1, 'unexpected command');
  };
  return { fs, calls, executor };
}

const answer = (replace: string, find = FIND, path = 'src/program.js') =>
  JSON.stringify({ explanation: 'guard the undefined argument', edits: [{ path, find, replace }] });
const fixed = () => answer(`${FIND} // FIXED`);
const partial = () => answer(`${FIND} // PARTIAL`);
const broken = () => answer(`${FIND} // BROKEN`);

function options(r: Rig, model: RepairOptions['model'], over: Partial<RepairOptions> = {}): RepairOptions {
  return {
    sandbox: true,
    repoRoot: ROOT,
    model,
    modelLabel: 'fake',
    executor: r.executor,
    rite: rite(),
    maxAttempts: 3,
    fs: r.fs,
    detect: async () => ({ hasPackageJson: true, packageManager: 'npm', buildScript: 'build', testScript: 'test' }),
    ...over,
  };
}

describe('runAiRepair: keeps an improving attempt', () => {
  it('keeps an attempt that reaches green, writes the edit, builds the patch and stops', async () => {
    const r = rig();
    const model = fakeModel([fixed()]);

    const out = await runAiRepair(options(r, model));

    expect(out.status).toBe('ran');
    expect(out.attempts).toHaveLength(1);
    expect(out.attempts[0]).toMatchObject({ outcome: 'kept', classification: 'improved', exitCodes: { install: 0, build: 0, test: 0 } });
    expect(out.green).toBe(true);
    expect(out.keptCount).toBe(1);
    expect(out.editedFiles).toEqual(['src/program.js']);
    expect(out.keptPatch).toContain('--- a/src/program.js');
    expect(out.keptPatch).toContain('+    this.name = basename(argv[1]); // FIXED');
    expect(r.fs.text(FILE)).toContain('// FIXED');
    expect(model.prompts).toHaveLength(1);
    expect(out.baseline).toEqual({ install: 0, build: 1, test: 1 });
    expect(out.stoppedBecause).toMatch(/green/);
  });

  it('runs build and test through the SAME executor it was given', async () => {
    const r = rig();
    await runAiRepair(options(r, fakeModel([fixed()])));
    expect(r.calls).toContain('npm run build');
    expect(r.calls).toContain('npm run test');
  });

  it('keeps a partial improvement and feeds the NEW failing output into the next attempt', async () => {
    const r = rig();
    const model = fakeModel([
      partial(),
      answer(`${FIND} // FIXED`, `${FIND} // PARTIAL`),
    ]);

    const out = await runAiRepair(options(r, model));

    expect(out.attempts.map((a) => a.outcome)).toEqual(['kept', 'kept']);
    expect(out.green).toBe(true);
    expect(model.prompts[0]).toContain('TypeError [ERR_INVALID_ARG_TYPE]');
    expect(model.prompts[1]).toContain('NEW OUTPUT: test failed');
    expect(model.prompts[1]).not.toContain('ERR_INVALID_ARG_TYPE');
    expect(out.attempts[0]!.exitCodes).toEqual({ install: 0, build: 0, test: 1 });
    // The net patch is against the pre-AI file: one changed line, no PARTIAL left in it.
    expect(out.keptPatch).toContain('// FIXED');
    expect(out.keptPatch).not.toContain('PARTIAL');
  });

  it('never stores the raw prompt', async () => {
    const r = rig();
    const out = await runAiRepair(options(r, fakeModel([fixed()])));
    const json = JSON.stringify(out);
    expect(json).not.toContain('UNTRUSTED_DATA');
    expect(json).not.toContain('SECURITY RULES');
  });
});

describe('runAiRepair: restores a non-improving attempt byte for byte', () => {
  it('restores an attempt that changes nothing in the results', async () => {
    const r = rig();
    const before = Buffer.from(r.fs.files.get(FILE)!);

    const out = await runAiRepair(options(r, fakeModel([broken()]), { maxAttempts: 1 }));

    expect(out.attempts[0]).toMatchObject({ outcome: 'restored', classification: 'no-change', restoreVerified: true });
    expect(out.attempts[0]!.diff).toContain('// BROKEN'); // the exact diff is recorded
    expect(r.fs.files.get(FILE)!.equals(before)).toBe(true);
    expect(out.keptCount).toBe(0);
    expect(out.keptPatch).toBe('');
    expect(out.editedFiles).toEqual([]);
    expect(out.green).toBe(false);
  });

  it('restores an attempt that turns a green phase red', async () => {
    const r = rig({ baseline: { build: 0, test: 1 } });
    const before = Buffer.from(r.fs.files.get(FILE)!);

    const out = await runAiRepair(options(r, fakeModel([broken()]), { maxAttempts: 1 }));

    expect(out.attempts[0]).toMatchObject({ outcome: 'restored', classification: 'regressed', exitCodes: { install: 0, build: 1, test: 1 } });
    expect(r.fs.files.get(FILE)!.equals(before)).toBe(true);
  });

  it('after a restore the next attempt starts from the original file', async () => {
    const r = rig();
    const model = fakeModel([broken(), fixed()]);
    const out = await runAiRepair(options(r, model));
    expect(out.attempts.map((a) => a.outcome)).toEqual(['restored', 'kept']);
    expect(out.keptPatch).not.toContain('BROKEN');
  });

  it('stops and says the state is uncertain when a restore cannot be verified', async () => {
    const r = rig({ onBroken: (fs) => fs.failWrites.add(FILE) });

    const out = await runAiRepair(options(r, fakeModel([broken(), fixed()])));

    expect(out.attempts).toHaveLength(1);
    expect(out.attempts[0]).toMatchObject({ outcome: 'restored', restoreVerified: false });
    expect(out.uncertain).toBe(true);
    expect(out.green).toBe(false);
    expect(out.stoppedBecause).toMatch(/restore/);
  });

  it('a failed write is an apply-failed attempt, with the original bytes intact', async () => {
    const r = rig();
    r.fs.failWrites.add(FILE);
    const before = Buffer.from(r.fs.files.get(FILE)!);

    const out = await runAiRepair(options(r, fakeModel([fixed()]), { maxAttempts: 1 }));

    expect(out.attempts[0]).toMatchObject({ outcome: 'apply-failed', restoreVerified: true });
    expect(r.fs.files.get(FILE)!.equals(before)).toBe(true);
    expect(r.calls.filter((c) => c === 'npm run build')).toHaveLength(1); // baseline only
  });
});

describe('runAiRepair: limits and failed attempts', () => {
  it('stops at the maximum number of attempts', async () => {
    const r = rig();
    const model = fakeModel([broken()]);
    const out = await runAiRepair(options(r, model, { maxAttempts: 2 }));
    expect(out.attempts).toHaveLength(2);
    expect(model.prompts).toHaveLength(2);
    expect(out.attemptsAllowed).toBe(2);
    expect(out.stoppedBecause).toMatch(/limit of 2/);
  });

  it('clamps the attempt count to 1..5', async () => {
    expect((await runAiRepair(options(rig(), fakeModel([broken()]), { maxAttempts: 99 }))).attempts).toHaveLength(5);
    expect((await runAiRepair(options(rig(), fakeModel([broken()]), { maxAttempts: 0 }))).attempts).toHaveLength(1);
  });

  it('counts a throwing model, an empty answer and a timeout as failed attempts, and writes nothing', async () => {
    const r = rig();
    const timedOut: DiagnosticModelPort = {
      complete: async () => '',
      lastError: () => 'model timed out after 1000ms',
    };
    const o1 = await runAiRepair(options(r, fakeModel([new Error('boom')]), { maxAttempts: 1 }));
    expect(o1.attempts[0]).toMatchObject({ outcome: 'model-error' });
    expect(o1.attempts[0]!.detail).toMatch(/boom/);

    const o2 = await runAiRepair(options(r, fakeModel(['']), { maxAttempts: 1 }));
    expect(o2.attempts[0]).toMatchObject({ outcome: 'model-error', detail: 'model returned no output' });

    const o3 = await runAiRepair(options(r, timedOut, { maxAttempts: 1 }));
    expect(o3.attempts[0]).toMatchObject({ outcome: 'timed-out' });

    expect(r.fs.writes).toEqual([]);
    expect(r.fs.text(FILE)).toBe(ORIG);
  });

  it('model errors use up attempts and a later good attempt can still succeed', async () => {
    const r = rig();
    const out = await runAiRepair(options(r, fakeModel([new Error('boom'), '', fixed()])));
    expect(out.attempts.map((a) => a.outcome)).toEqual(['model-error', 'model-error', 'kept']);
    expect(out.green).toBe(true);
  });

  it('a rejected answer counts as a failed attempt and nothing is written', async () => {
    const r = rig({ files: { '/repo/package.json': '{"name":"x"}' } });
    const bad = answer('{"name":"y"}', '"name":"x"', 'package.json');
    const out = await runAiRepair(options(r, fakeModel([bad, 'not json']), { maxAttempts: 2 }));
    expect(out.attempts.map((a) => a.outcome)).toEqual(['rejected', 'rejected']);
    expect(out.attempts[0]!.detail).toMatch(/package\.json|not shown/);
    expect(r.fs.writes).toEqual([]);
  });
});

describe('runAiRepair: guards', () => {
  it('never runs without the sandbox: no model call, no command, no file access', async () => {
    const r = rig();
    const model = fakeModel([fixed()]);

    const out = await runAiRepair(options(r, model, { sandbox: false }));

    expect(out.status).toBe('skipped');
    expect(out.skipReason).toBe(AI_NEEDS_SANDBOX_REASON);
    expect(model.prompts).toEqual([]);
    expect(r.calls).toEqual([]);
    expect(r.fs.writes).toEqual([]);
  });

  it('skips when the dependency stage is already green, unsupported or failed at install', async () => {
    for (const finalBuildStatus of ['green', 'unsupported', 'install-failed'] as const) {
      const r = rig();
      const model = fakeModel([fixed()]);
      const out = await runAiRepair(options(r, model, { rite: rite({ finalBuildStatus }) }));
      expect(out.status).toBe('skipped');
      expect(model.prompts).toEqual([]);
      expect(r.calls).toEqual([]);
    }
  });

  it('skips when the install still fails: that is not a source-code failure', async () => {
    const r = rig({ installExit: 1 });
    const model = fakeModel([fixed()]);
    const out = await runAiRepair(options(r, model));
    expect(out.status).toBe('skipped');
    expect(out.skipReason).toMatch(/install/);
    expect(model.prompts).toEqual([]);
  });

  it('skips when build and tests already pass', async () => {
    const r = rig({ baseline: { build: 0, test: 0 } });
    const model = fakeModel([fixed()]);
    const out = await runAiRepair(options(r, model));
    expect(out.status).toBe('skipped');
    expect(out.skipReason).toMatch(/no failure/);
    expect(model.prompts).toEqual([]);
  });

  it('skips when no editable source file can be identified', async () => {
    const r = rig({ files: { '/repo/src/program.js': ORIG } });
    r.fs.files.delete(FILE);
    const model = fakeModel([fixed()]);
    const out = await runAiRepair(options(r, model));
    expect(out.status).toBe('skipped');
    expect(out.skipReason).toMatch(/no editable source file/);
    expect(model.prompts).toEqual([]);
  });
});
