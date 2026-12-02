import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('execa');

import { execa } from 'execa';
import { defaultDockerRunner } from './runner.js';

describe('defaultDockerRunner', () => {
  beforeEach(() => vi.resetAllMocks());

  it('reports a timed-out run as a failure, never as exit 0', async () => {
    vi.mocked(execa).mockResolvedValueOnce({ timedOut: true, exitCode: undefined, stdout: '', stderr: '' } as never);
    const result = await defaultDockerRunner(['run'], 1000);
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).not.toBe(0);
  });

  it('reports a run killed by a signal (no exit code) as a failure', async () => {
    vi.mocked(execa).mockResolvedValueOnce({ timedOut: false, exitCode: undefined, signal: 'SIGKILL', stdout: '', stderr: '' } as never);
    const result = await defaultDockerRunner(['run'], 1000);
    expect(result.exitCode).not.toBe(0);
  });

  it('passes a real exit code through unchanged', async () => {
    vi.mocked(execa).mockResolvedValueOnce({ timedOut: false, exitCode: 0, stdout: 'ok', stderr: '' } as never);
    expect((await defaultDockerRunner(['run'], 1000)).exitCode).toBe(0);
    vi.mocked(execa).mockResolvedValueOnce({ timedOut: false, exitCode: 3, stdout: '', stderr: 'x' } as never);
    expect((await defaultDockerRunner(['run'], 1000)).exitCode).toBe(3);
  });
});

describe('defaultDockerRunner: timeout is exactly 124', () => {
  beforeEach(() => vi.resetAllMocks());

  it('returns exit 124 when execa resolves with timedOut true and no exit code', async () => {
    vi.mocked(execa).mockResolvedValueOnce({ timedOut: true, exitCode: undefined, stdout: '', stderr: '' } as never);
    const result = await defaultDockerRunner(['run'], 1000);
    expect(result.exitCode).toBe(124);
    expect(result.timedOut).toBe(true);
  });

  it('returns exit 124 when execa throws an error flagged timedOut', async () => {
    vi.mocked(execa).mockRejectedValueOnce(Object.assign(new Error('Command failed'), { timedOut: true }));
    const result = await defaultDockerRunner(['run'], 1000);
    expect(result.exitCode).toBe(124);
    expect(result.timedOut).toBe(true);
  });

  it('returns exit 124 when execa throws an error whose message says it timed out', async () => {
    vi.mocked(execa).mockRejectedValueOnce(new Error('Command timed out after 1000 milliseconds'));
    const result = await defaultDockerRunner(['run'], 1000);
    expect(result.exitCode).toBe(124);
    expect(result.timedOut).toBe(true);
  });

  it('returns exit 1 (not 0, not 124) when execa throws a non-timeout error', async () => {
    vi.mocked(execa).mockRejectedValueOnce(new Error('spawn docker ENOENT'));
    const result = await defaultDockerRunner(['run'], 1000);
    expect(result.exitCode).toBe(1);
    expect(result.timedOut).toBe(false);
  });
});
