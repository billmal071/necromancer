import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { resolveExitCode, exitCodeFromError, TIMEOUT_EXIT_CODE } from './exit-code.ts';

describe('resolveExitCode', () => {
  it('is 124 when timedOut is true, even if an exit code is present', () => {
    expect(resolveExitCode({ timedOut: true, exitCode: undefined })).toBe(124);
    expect(resolveExitCode({ timedOut: true, exitCode: 0 })).toBe(124);
  });

  it('is 1 when there is no exit code', () => {
    expect(resolveExitCode({ exitCode: undefined })).toBe(1);
    expect(resolveExitCode({})).toBe(1);
    expect(resolveExitCode({ timedOut: false, exitCode: undefined })).toBe(1);
  });

  it('passes a real exit code through', () => {
    expect(resolveExitCode({ exitCode: 0 })).toBe(0);
    expect(resolveExitCode({ exitCode: 2 })).toBe(2);
  });

  it('never returns 0 unless a real exit code of 0 was given and no timeout happened', () => {
    fc.assert(
      fc.property(
        fc.option(fc.integer({ min: 0, max: 255 }), { nil: undefined }),
        fc.boolean(),
        (exitCode, timedOut) => {
          const code = resolveExitCode({ exitCode, timedOut });
          if (code === 0) {
            expect(exitCode).toBe(0);
            expect(timedOut).toBe(false);
          }
        },
      ),
    );
  });
});

describe('exitCodeFromError', () => {
  it('is 124 for a thrown timeout and 1 otherwise', () => {
    expect(exitCodeFromError({ timedOut: true })).toBe(TIMEOUT_EXIT_CODE);
    expect(exitCodeFromError(new Error('boom'))).toBe(1);
    expect(exitCodeFromError(null)).toBe(1);
  });
});
