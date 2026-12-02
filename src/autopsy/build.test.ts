import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBuild } from './build.ts';

vi.mock('execa');

describe('runBuild', () => {
  let tsRepo = '';
  let jsRepo = '';
  beforeEach(() => {
    vi.resetAllMocks();
    tsRepo = mkdtempSync(join(tmpdir(), 'nec-build-ts-'));
    writeFileSync(join(tsRepo, 'tsconfig.json'), '{}');
    jsRepo = mkdtempSync(join(tmpdir(), 'nec-build-js-'));
  });
  afterEach(() => {
    rmSync(tsRepo, { recursive: true, force: true });
    rmSync(jsRepo, { recursive: true, force: true });
  });

  it('reports a labelled skip, not a failure, for plain JS with no build script and no tsconfig', async () => {
    const { execa } = await import('execa');
    const result = await runBuild(jsRepo, undefined);
    expect(result.exitCode).toBe(0);
    expect(result.command).toMatch(/^skipped: no build script/);
    expect(vi.mocked(execa)).not.toHaveBeenCalled();
  });

  it('runs npm run build when a build script exists', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    mockExeca.mockResolvedValueOnce({
      exitCode: 0,
      stdout: 'build complete',
      stderr: '',
    } as never);

    const result = await runBuild('/sandbox', 'tsc');
    expect(result.command).toBe('npm run build');
    expect(mockExeca).toHaveBeenCalledWith(
      'npm',
      ['run', 'build'],
      expect.any(Object),
    );
  });

  it('falls back to tsc --noEmit when no build script', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    mockExeca.mockResolvedValueOnce({
      exitCode: 0,
      stdout: '',
      stderr: '',
    } as never);

    const result = await runBuild(tsRepo, undefined);
    expect(result.command).toBe('tsc --noEmit');
    expect(mockExeca).toHaveBeenCalledWith(
      'tsc',
      ['--noEmit'],
      expect.any(Object),
    );
  });

  it('falls back to tsc --noEmit when build script is empty string', async () => {
    const { execa } = await import('execa');
    const mockExeca = vi.mocked(execa);

    mockExeca.mockResolvedValueOnce({
      exitCode: 0,
      stdout: '',
      stderr: '',
    } as never);

    const result = await runBuild(tsRepo, '');
    expect(result.command).toBe('tsc --noEmit');
  });
});

describe('runBuild: missing exit code and timeout are failures (host path)', () => {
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

    const result = await runBuild('/sandbox', 'build');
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

    const result = await runBuild('/sandbox', 'build');
    expect(result.exitCode).toBe(1);
  });
});
