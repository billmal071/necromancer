import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { unifiedDiff } from './diff.ts';

/** Minimal patch applier, used to check that a diff reproduces the "after" text. */
function applyDiff(before: string, diff: string): string {
  const src = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const lines = diff.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const out: string[] = [];
  let pos = 0;
  let last = '';
  for (const line of lines.slice(2)) {
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(line)!;
      const oldStart = Number(m[1]);
      const oldCount = Number(m[2]);
      const target = oldCount === 0 ? oldStart : oldStart - 1;
      while (pos < target) out.push(src[pos++]!);
      last = '';
    } else if (line.startsWith('\\')) {
      if (last === '+') out[out.length - 1] = out[out.length - 1]!.slice(0, -1);
    } else if (line.startsWith(' ')) {
      out.push(src[pos++]!);
      last = ' ';
    } else if (line.startsWith('-')) {
      pos++;
      last = '-';
    } else if (line.startsWith('+')) {
      out.push(line.slice(1) + '\n');
      last = '+';
    }
  }
  while (pos < src.length) out.push(src[pos++]!);
  return out.join('');
}

describe('unifiedDiff', () => {
  it('returns an empty string for equal text', () => {
    expect(unifiedDiff('f.js', 'a\nb\n', 'a\nb\n')).toBe('');
  });

  it('prints one changed line with context', () => {
    expect(unifiedDiff('f.js', 'a\nb\nc\n', 'a\nB\nc\n')).toBe(
      '--- a/f.js\n+++ b/f.js\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n',
    );
  });

  it('marks a missing final newline', () => {
    expect(unifiedDiff('f.js', 'a\nb', 'a\nb\n')).toBe(
      '--- a/f.js\n+++ b/f.js\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b\n',
    );
  });

  it('uses 0,0 for insertion into an empty file', () => {
    expect(unifiedDiff('f.js', '', 'x\n')).toBe('--- a/f.js\n+++ b/f.js\n@@ -0,0 +1,1 @@\n+x\n');
  });

  it('splits far-apart changes into two hunks', () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i + 1}\n`).join('');
    const after = before.replace('l2\n', 'L2\n').replace('l19\n', 'L19\n');
    const d = unifiedDiff('f.js', before, after);
    expect(d.match(/^@@/gm)).toHaveLength(2);
    expect(d).toContain('@@ -1,5 +1,5 @@');
    expect(d).toContain('@@ -16,5 +16,5 @@');
  });

  it('property: applying the diff to "before" gives "after"', () => {
    const text = fc
      .tuple(fc.array(fc.constantFrom('a', 'b', 'c', 'd'), { maxLength: 14 }), fc.boolean())
      .map(([ls, eol]) => (ls.length === 0 ? '' : ls.join('\n') + (eol ? '\n' : '')));
    fc.assert(
      fc.property(text, text, (before, after) => {
        const d = unifiedDiff('f.js', before, after);
        if (before === after) {
          expect(d).toBe('');
        } else {
          expect(applyDiff(before, d)).toBe(after);
        }
      }),
      { numRuns: 500 },
    );
  });
});
