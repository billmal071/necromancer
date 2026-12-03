/**
 * CLI flag parsing and fail-closed behaviour for the optional AI stage.
 * Everything with side effects is injected as a fake; no Docker, git, npm, model or disk.
 */
import { describe, it, expect, vi } from 'vitest';
import { parseArgs, runCli, usage, AI_NEEDS_SANDBOX_CLI_MESSAGE, DOCKER_MISSING_MESSAGE, type CliDeps } from './cli-core.ts';

const URL = 'https://github.com/owner/repo';
const argv = (...args: string[]) => ['node', 'necromancer', ...args];

function sink() {
  const chunks: string[] = [];
  return { write: (t: string) => { chunks.push(t); return true; }, text: () => chunks.join('') };
}

function makeDeps(over: { dockerAvailable?: boolean; verdict?: string; aiAssisted?: boolean } = {}) {
  const stdout = sink();
  const stderr = sink();
  const fakeExecutor = vi.fn();
  const fakeModel = { complete: vi.fn(async () => '') };
  const aiResult = { status: 'ran', attempts: [{}], keptCount: 1, attemptsAllowed: 3, keptPatch: 'x', editedFiles: [], green: true, uncertain: false };
  const mocks = {
    checkDocker: vi.fn(async () => over.dockerAvailable ?? true),
    makeExecutor: vi.fn((_image: string) => fakeExecutor as never),
    runAutopsy: vi.fn(async () => ({ status: 'build-failed', sandboxPath: '/tmp/necromancer-abc' }) as never),
    runRite: vi.fn(async () => ({ status: 'budget-exhausted', finalBuildStatus: 'build-failed', stepsExecuted: [] }) as never),
    writeReport: vi.fn(async (..._a: unknown[]) => ({
      verdict: over.verdict ?? 'resurrected',
      reportPath: '/out/report.md',
      aiAssisted: over.aiAssisted,
    }) as never),
    makeModel: vi.fn((_m: string) => fakeModel as never),
    runAiRepair: vi.fn(async (..._a: unknown[]) => aiResult as never),
    mkdir: vi.fn(async () => undefined),
    cleanup: vi.fn(async () => undefined),
    stdout,
    stderr,
  };
  return { deps: mocks as unknown as CliDeps, mocks, stdout, stderr, fakeExecutor, fakeModel, aiResult };
}

describe('parseArgs: --ai flags', () => {
  it('the AI stage is off by default and leaves no trace in the parsed args', () => {
    const parsed = parseArgs(argv(URL), sink());
    expect(parsed).not.toBeNull();
    expect('ai' in parsed!).toBe(false);
  });

  it('--ai turns it on with the defaults: kiro, 3 attempts', () => {
    expect(parseArgs(argv(URL, '--ai'), sink())?.ai).toEqual({ model: 'kiro', attempts: 3 });
  });

  it('--ai-model and --ai-attempts are parsed, in any order', () => {
    expect(parseArgs(argv(URL, '--ai', '--ai-model', 'claude', '--ai-attempts', '5'), sink())?.ai).toEqual({ model: 'claude', attempts: 5 });
    expect(parseArgs(argv('--ai-attempts', '1', '--ai-model', 'kiro', URL, '--ai'), sink())?.ai).toEqual({ model: 'kiro', attempts: 1 });
  });

  it('rejects an attempt count outside 1..5 or not an integer', () => {
    for (const bad of ['0', '6', '-1', 'abc', '2.5', '']) {
      const err = sink();
      expect(parseArgs(argv(URL, '--ai', '--ai-attempts', bad), err)).toBeNull();
      expect(err.text()).toContain('--ai-attempts must be an integer from 1 to 5');
    }
    const err = sink();
    expect(parseArgs(argv(URL, '--ai', '--ai-attempts'), err)).toBeNull();
  });

  it('rejects a model other than kiro or claude, or a missing one', () => {
    for (const bad of ['gpt', 'kiro-cli', 'sh', 'KIRO']) {
      const err = sink();
      expect(parseArgs(argv(URL, '--ai', '--ai-model', bad), err)).toBeNull();
      expect(err.text()).toContain('--ai-model must be kiro or claude');
    }
    expect(parseArgs(argv(URL, '--ai', '--ai-model'), sink())).toBeNull();
  });

  it('--ai-model and --ai-attempts alone do not enable the AI stage: they are errors', () => {
    for (const flags of [['--ai-model', 'claude'], ['--ai-attempts', '2']]) {
      const err = sink();
      expect(parseArgs(argv(URL, ...flags), err)).toBeNull();
      expect(err.text()).toContain('only apply together with --ai');
    }
  });

  it('keeps the existing flags working next to --ai', () => {
    const p = parseArgs(argv(URL, '--sandbox', '--budget', '4', '--ai'), sink());
    expect(p).toMatchObject({ sandbox: true, budget: 4, ai: { model: 'kiro', attempts: 3 } });
  });
});

describe('usage', () => {
  it('documents the new flags', () => {
    const s = sink();
    usage(s);
    expect(s.text()).toContain('--ai');
    expect(s.text()).toContain('--ai-model');
    expect(s.text()).toContain('--ai-attempts');
    expect(s.text()).toContain('Requires --sandbox');
  });
});

describe('runCli: --ai without --sandbox fails closed', () => {
  it('exits 1 with the clear message and runs nothing', async () => {
    const { deps, mocks, stderr, stdout } = makeDeps();

    const code = await runCli(argv(URL, '--ai'), deps);

    expect(code).toBe(1);
    expect(stderr.text()).toBe(AI_NEEDS_SANDBOX_CLI_MESSAGE);
    expect(stderr.text()).toContain('--ai requires --sandbox');
    expect(mocks.checkDocker).not.toHaveBeenCalled();
    expect(mocks.runAutopsy).not.toHaveBeenCalled();
    expect(mocks.runRite).not.toHaveBeenCalled();
    expect(mocks.makeModel).not.toHaveBeenCalled();
    expect(mocks.runAiRepair).not.toHaveBeenCalled();
    expect(mocks.writeReport).not.toHaveBeenCalled();
    expect(stdout.text()).toBe('');
  });

  it('--ai --sandbox with Docker missing also stops before anything runs', async () => {
    const { deps, mocks, stderr } = makeDeps({ dockerAvailable: false });
    expect(await runCli(argv(URL, '--ai', '--sandbox'), deps)).toBe(1);
    expect(stderr.text()).toBe(DOCKER_MISSING_MESSAGE);
    expect(mocks.runAutopsy).not.toHaveBeenCalled();
    expect(mocks.runAiRepair).not.toHaveBeenCalled();
  });
});

describe('runCli: --ai --sandbox', () => {
  it('runs the AI stage after the rite with the sandbox executor, and gives the result to the report', async () => {
    const { deps, mocks, fakeExecutor, fakeModel, aiResult, stdout } = makeDeps({ aiAssisted: true });

    const code = await runCli(argv(URL, '--sandbox', '--ai', '--ai-model', 'claude', '--ai-attempts', '2'), deps);

    expect(code).toBe(0);
    expect(mocks.makeModel).toHaveBeenCalledWith('claude');
    expect(mocks.runAiRepair).toHaveBeenCalledTimes(1);
    const call = mocks.runAiRepair.mock.calls[0]![0] as Record<string, unknown>;
    expect(call).toMatchObject({
      sandbox: true,
      repoRoot: '/tmp/necromancer-abc',
      model: fakeModel,
      modelLabel: 'claude',
      executor: fakeExecutor,
      maxAttempts: 2,
    });
    expect(call['rite']).toMatchObject({ status: 'budget-exhausted' });
    // Order: autopsy, rite, AI stage, report.
    const order = [mocks.runRite, mocks.runAiRepair, mocks.writeReport].map((m) => m.mock.invocationCallOrder[0]!);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(mocks.writeReport.mock.calls[0]![3]).toBe(aiResult);
    expect(stdout.text()).toContain('with AI-assisted edits');
  });

  it('defaults to kiro and 3 attempts', async () => {
    const { deps, mocks } = makeDeps();
    await runCli(argv(URL, '--sandbox', '--ai'), deps);
    expect(mocks.makeModel).toHaveBeenCalledWith('kiro');
    expect((mocks.runAiRepair.mock.calls[0]![0] as Record<string, unknown>)['maxAttempts']).toBe(3);
  });

  it('without --ai the stage never runs and the report gets no AI result', async () => {
    const { deps, mocks } = makeDeps();
    await runCli(argv(URL, '--sandbox'), deps);
    expect(mocks.makeModel).not.toHaveBeenCalled();
    expect(mocks.runAiRepair).not.toHaveBeenCalled();
    expect(mocks.writeReport.mock.calls[0]![3]).toBeUndefined();
  });

  it('exit code follows the verdict: 0 resurrected, 1 partial or still-dead', async () => {
    const expected: Record<string, number> = { resurrected: 0, healthy: 0, partial: 1, 'still-dead': 1 };
    for (const [verdict, want] of Object.entries(expected)) {
      const { deps } = makeDeps({ verdict });
      expect(await runCli(argv(URL, '--sandbox', '--ai'), deps)).toBe(want);
    }
  });

  it('exits 1 when the AI stage throws, and still removes the clone', async () => {
    const { deps, mocks, stderr } = makeDeps();
    mocks.runAiRepair.mockRejectedValueOnce(new Error('boom'));
    expect(await runCli(argv(URL, '--sandbox', '--ai'), deps)).toBe(1);
    expect(stderr.text()).toContain('Error during AI repair');
    expect(mocks.writeReport).not.toHaveBeenCalled();
    expect(mocks.cleanup).toHaveBeenCalledTimes(1);
  });
});
