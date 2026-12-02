import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runTests } from './test-runner.ts';

vi.mock('execa');

describe('runTests', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('returns undefined when no test script is present', async () => {
    const result = await runTests('/sandbox', undefined);
    expect(result).toBeUndefined();
  });

  it('returns undefined when test script is empty string', async () => {
    const result = await runTests('/sandbox', '');
    expect(result).toBeUndefined();
  });

  it('returns a StepResult when test script is present', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    mockExeca.mockResolvedValueOnce({
      exitCode: 0,
      stdout: 'All tests passed',
      stderr: '',
    } as never);

    const result = await runTests('/sandbox', 'vitest run');
    expect(result).toBeDefined();
    expect(result?.exitCode).toBe(0);
    expect(result?.stdout).toContain('All tests passed');
  });

  it('returns non-zero exitCode on test failure', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    mockExeca.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '1 test failed',
      stderr: '',
    } as never);

    const result = await runTests('/sandbox', 'jest');
    expect(result).toBeDefined();
    expect(result?.exitCode).not.toBe(0);
  });
});

describe('runTests: missing exit code and timeout are failures (host path)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('reports exit 124 when execa says timedOut and gives no exit code', async () => {
    const { execa } = await import('execa');
    vi.mocked(execa).mockResolvedValueOnce({
      timedOut: true,
      exitCode: undefined,
      stdout: '',
      stderr: '',
    } as never);

    const result = await runTests('/sandbox', 'test');
    expect(result?.exitCode).toBe(124);
  });

  it('reports exit 1 when execa gives no exit code and no timeout', async () => {
    const { execa } = await import('execa');
    vi.mocked(execa).mockResolvedValueOnce({
      timedOut: false,
      exitCode: undefined,
      signal: 'SIGKILL',
      stdout: '',
      stderr: '',
    } as never);

    const result = await runTests('/sandbox', 'test');
    expect(result?.exitCode).toBe(1);
  });
});
