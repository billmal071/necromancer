import { describe, it, expect, vi } from 'vitest';
import {
  buildModelArgv,
  cliModel,
  fakeModel,
  stripAnsi,
  MAX_MODEL_STDOUT,
  MODEL_BINARIES,
  type RunFn,
} from './model.ts';

const ok = (stdout: string) => ({ stdout, stderr: '', exitCode: 0, timedOut: false });

describe('buildModelArgv', () => {
  it('kiro-cli: fixed args, trusts no tools, prompt is the last single element', () => {
    const prompt = 'fix it; rm -rf / $(whoami) `id` "quoted" \n second line';
    const argv = buildModelArgv('kiro-cli', prompt);
    expect(argv).toEqual(['chat', '--no-interactive', '--trust-tools=', prompt]);
    expect(argv.filter((a) => a === prompt)).toHaveLength(1);
  });

  it('claude: fixed args, no tools allowed, one turn, prompt is a single element', () => {
    const prompt = 'hello world with spaces';
    expect(buildModelArgv('claude', prompt)).toEqual([
      '-p', prompt, '--allowedTools', '', '--max-turns', '1',
    ]);
  });

  it('rejects any binary outside the allowlist', () => {
    expect(MODEL_BINARIES).toEqual(['kiro-cli', 'claude']);
    for (const bad of ['sh', 'bash', '/bin/sh', 'kiro', 'claude ', 'node', '../claude', '']) {
      expect(() => buildModelArgv(bad, 'p')).toThrow(/not allowed/);
    }
  });

  it('rejects an empty prompt, a NUL byte and an oversized prompt', () => {
    expect(() => buildModelArgv('claude', '')).toThrow();
    expect(() => buildModelArgv('claude', 'a\0b')).toThrow(/NUL/);
    expect(() => buildModelArgv('claude', 'x'.repeat(100_001))).toThrow(/too large/);
  });
});

describe('stripAnsi', () => {
  it('removes colour, cursor and OSC sequences', () => {
    expect(stripAnsi('\u001B[31mred\u001B[0m \u001B[2K\u001B[1Gdone')).toBe('red done');
    expect(stripAnsi('a\u001B]0;title\u0007b')).toBe('ab');
  });
});

describe('cliModel', () => {
  it('throws at construction for a binary outside the allowlist', () => {
    expect(() => cliModel('sh')).toThrow(/not allowed/);
  });

  it('runs the binary with the fixed argv, the prompt as ONE element, no shell, in a non-repo cwd', async () => {
    const run = vi.fn(async (_f: string, _a: string[], _o: { timeoutMs: number; cwd: string }) => ok('{"a":1}'));
    const model = cliModel('kiro-cli', run, '/neutral');
    const prompt = 'a prompt with $(subshell) and ; semicolons';

    const out = await model.complete(prompt, { timeoutMs: 1234 });

    expect(out).toBe('{"a":1}');
    expect(run).toHaveBeenCalledTimes(1);
    const [file, args, opts] = run.mock.calls[0]!;
    expect(file).toBe('kiro-cli');
    expect(args).toEqual(['chat', '--no-interactive', '--trust-tools=', prompt]);
    expect(opts).toEqual({ timeoutMs: 1234, cwd: '/neutral' });
    expect(model.lastError()).toBeUndefined();
  });

  it('strips ANSI codes from the output', async () => {
    const model = cliModel('claude', async () => ok('\u001B[32m{"ok":true}\u001B[0m\n'), '/n');
    expect(await model.complete('p', { timeoutMs: 1 })).toBe('{"ok":true}');
  });

  it('enforces the 64 KB stdout cap: oversize output is an error, not a truncation', async () => {
    const model = cliModel('claude', async () => ok('x'.repeat(MAX_MODEL_STDOUT + 1)), '/n');
    expect(await model.complete('p', { timeoutMs: 1 })).toBe('');
    expect(model.lastError()).toMatch(/exceeded/);
  });

  it('accepts output of exactly the cap', async () => {
    const model = cliModel('claude', async () => ok('x'.repeat(MAX_MODEL_STDOUT)), '/n');
    expect((await model.complete('p', { timeoutMs: 1 })).length).toBe(MAX_MODEL_STDOUT);
  });

  it('never throws: timeout, non-zero exit, missing exit code, empty output and a throwing runner', async () => {
    const cases: Array<[RunFn, RegExp]> = [
      [async () => ({ stdout: '', stderr: '', timedOut: true }), /timed out/],
      [async () => ({ stdout: 'x', stderr: '', exitCode: 2, timedOut: false }), /code 2/],
      [async () => ({ stdout: 'x', stderr: '', timedOut: false }), /code none/],
      [async () => ok('   \n'), /no output/],
      [async () => { throw new Error('spawn ENOENT'); }, /ENOENT/],
    ];
    for (const [run, re] of cases) {
      const model = cliModel('kiro-cli', run, '/n');
      await expect(model.complete('p', { timeoutMs: 1 })).resolves.toBe('');
      expect(model.lastError()).toMatch(re);
    }
  });

  it('a bad prompt returns an error result instead of throwing', async () => {
    const run = vi.fn(async () => ok('x'));
    const model = cliModel('kiro-cli', run, '/n');
    await expect(model.complete('', { timeoutMs: 1 })).resolves.toBe('');
    expect(run).not.toHaveBeenCalled();
    expect(model.lastError()).toMatch(/non-empty/);
  });
});

describe('fakeModel', () => {
  it('returns scripted strings, throws scripted errors, repeats the last entry and records prompts', async () => {
    const m = fakeModel(['one', new Error('boom')]);
    expect(await m.complete('p1', { timeoutMs: 1 })).toBe('one');
    await expect(m.complete('p2', { timeoutMs: 1 })).rejects.toThrow('boom');
    await expect(m.complete('p3', { timeoutMs: 1 })).rejects.toThrow('boom');
    expect(m.prompts).toEqual(['p1', 'p2', 'p3']);
  });
});
