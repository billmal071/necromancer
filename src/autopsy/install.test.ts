import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runInstall } from './install.ts';

vi.mock('execa');

describe('runInstall', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('returns non-zero exitCode when install fails', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    // Simulate a failed install
    mockExeca.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '',
      stderr: 'npm ERR! peer dep conflict',
      command: 'npm install',
      all: 'npm ERR! peer dep conflict',
    } as never);

    const result = await runInstall('/some/sandbox', 'npm');
    expect(result.exitCode).not.toBe(0);
  });

  it('returns exitCode 0 on success', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    mockExeca.mockResolvedValueOnce({
      exitCode: 0,
      stdout: 'added 100 packages',
      stderr: '',
      command: 'npm install',
      all: 'added 100 packages',
    } as never);

    const result = await runInstall('/some/sandbox', 'npm');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('100 packages');
  });

  it('uses pnpm command for pnpm package manager', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    mockExeca.mockResolvedValueOnce({
      exitCode: 0,
      stdout: '',
      stderr: '',
    } as never);

    await runInstall('/some/sandbox', 'pnpm');
    expect(mockExeca).toHaveBeenCalledWith(
      'pnpm',
      expect.arrayContaining(['install']),
      expect.any(Object),
    );
  });

  it('uses yarn install on the host for yarn package manager (host path unchanged)', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    mockExeca.mockResolvedValueOnce({ exitCode: 0, stdout: '', stderr: '' } as never);

    await runInstall('/some/sandbox', 'yarn');
    expect(mockExeca).toHaveBeenCalledWith(
      'yarn',
      ['install', '--frozen-lockfile'],
      expect.any(Object),
    );
  });

  it('records durationMs', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    mockExeca.mockResolvedValueOnce({
      exitCode: 0,
      stdout: '',
      stderr: '',
    } as never);

    const result = await runInstall('/some/sandbox', 'npm');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });
});

describe('runInstall: missing exit code and timeout are failures (host path)', () => {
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

    const result = await runInstall('/some/sandbox', 'npm');
    expect(result.exitCode).toBe(124);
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

    const result = await runInstall('/some/sandbox', 'npm');
    expect(result.exitCode).toBe(1);
  });

  it('reports exit 124 when execa throws a timeout error', async () => {
    const { execa } = await import('execa');
    vi.mocked(execa).mockRejectedValueOnce(Object.assign(new Error('timed out'), { timedOut: true }));

    const result = await runInstall('/some/sandbox', 'npm');
    expect(result.exitCode).toBe(124);
  });
});
