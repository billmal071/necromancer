/**
 * Unified diff without git or a shell. Pure.
 *
 * Lines keep their trailing "\n", so a missing final newline is a real difference and is
 * printed with the usual "\ No newline at end of file" marker.
 */

const CONTEXT = 3;
/** Above this many cells the LCS table is skipped and the changed middle is one block. */
const MAX_LCS_CELLS = 4_000_000;

type Op = { t: ' ' | '-' | '+'; line: string };

function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** Edit script between two line arrays. Trims the common prefix and suffix first. */
function diffLines(a: string[], b: string[]): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);
  const ops: Op[] = [];
  for (let i = 0; i < pre; i++) ops.push({ t: ' ', line: a[i]! });

  const n = midA.length;
  const m = midB.length;
  if (n === 0 || m === 0 || n * m > MAX_LCS_CELLS) {
    for (const line of midA) ops.push({ t: '-', line });
    for (const line of midB) ops.push({ t: '+', line });
  } else {
    // lcs[i][j] = LCS length of midA[i..] and midB[j..]
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] =
          midA[i] === midB[j]
            ? lcs[(i + 1) * w + j + 1]! + 1
            : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ t: ' ', line: midA[i]! });
        i++;
        j++;
      } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) {
        ops.push({ t: '-', line: midA[i]! });
        i++;
      } else {
        ops.push({ t: '+', line: midB[j]! });
        j++;
      }
    }
    while (i < n) ops.push({ t: '-', line: midA[i++]! });
    while (j < m) ops.push({ t: '+', line: midB[j++]! });
  }

  for (let k = a.length - suf; k < a.length; k++) ops.push({ t: ' ', line: a[k]! });
  return ops;
}

function printLine(op: Op): string {
  return op.line.endsWith('\n') ? `${op.t}${op.line}` : `${op.t}${op.line}\n\\ No newline at end of file\n`;
}

/**
 * Unified diff of one file, or '' when the contents are equal.
 * `path` is repo-relative and is used for both sides (a/<path>, b/<path>).
 */
export function unifiedDiff(path: string, before: string, after: string): string {
  if (before === after) return '';
  const ops = diffLines(splitLines(before), splitLines(after));

  const changed: number[] = [];
  ops.forEach((op, idx) => {
    if (op.t !== ' ') changed.push(idx);
  });
  if (changed.length === 0) return '';

  // Group changes whose context windows touch or overlap.
  const groups: Array<[number, number]> = [];
  for (const idx of changed) {
    const last = groups[groups.length - 1];
    if (last !== undefined && idx - last[1] <= 2 * CONTEXT + 1) last[1] = idx;
    else groups.push([idx, idx]);
  }

  // Old/new line number before each op.
  const oldAt: number[] = [];
  const newAt: number[] = [];
  let o = 1;
  let nn = 1;
  for (const op of ops) {
    oldAt.push(o);
    newAt.push(nn);
    if (op.t !== '+') o++;
    if (op.t !== '-') nn++;
  }

  const out: string[] = [`--- a/${path}\n`, `+++ b/${path}\n`];
  for (const [first, last] of groups) {
    const from = Math.max(0, first - CONTEXT);
    const to = Math.min(ops.length - 1, last + CONTEXT);
    const slice = ops.slice(from, to + 1);
    const oldCount = slice.filter((x) => x.t !== '+').length;
    const newCount = slice.filter((x) => x.t !== '-').length;
    const oldStart = oldCount === 0 ? oldAt[from]! - 1 : oldAt[from]!;
    const newStart = newCount === 0 ? newAt[from]! - 1 : newAt[from]!;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n`);
    for (const op of slice) out.push(printLine(op));
  }
  return out.join('');
}
