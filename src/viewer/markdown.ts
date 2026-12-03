/**
 * Small, safe Markdown → HTML renderer for resurrection reports.
 *
 * Safety rules:
 *  - Every piece of input text goes through esc() before any markup is added,
 *    so raw HTML in the Markdown can never reach the output.
 *  - Only http:// and https:// URLs become links. Anything else (javascript:,
 *    data:, relative paths) is rendered as plain label text.
 */

/** Escape the five characters that can break HTML text or attribute values. */
export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SLOT = '\u0000';
const SLOT_RE = /\u0000(\d+)\u0000/g;

/** Bold and italic on already-escaped text. */
function emphasis(s: string): string {
  return s
    .replace(/\*\*(?!\s)(.+?)(?<!\s)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?!\s)(.+?)(?<!\s)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/\*(?!\s)(.+?)(?<!\s)\*/g, '<em>$1</em>')
    .replace(/(^|[^\w])_(?!\s)(.+?)(?<!\s)_(?!\w)/g, '$1<em>$2</em>');
}

/** Render inline Markdown: code, bold, italic, links. */
export function renderInline(text: string): string {
  const slots: string[] = [];
  const hold = (html: string): string => {
    slots.push(html);
    return `${SLOT}${slots.length - 1}${SLOT}`;
  };

  // NUL is our placeholder marker, so drop it from input. Then escape.
  let s = esc(text.replace(/\u0000/g, ''));

  // Code spans first, so their content is never touched by emphasis or links.
  s = s.replace(/`([^`]+)`/g, (_m, code: string) => hold(`<code>${code}</code>`));

  // Links. The URL is already escaped, so it cannot break out of the attribute.
  s = s.replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_m, label: string, url: string) => {
    const href = url.trim();
    const inner = emphasis(label);
    if (/^https?:\/\/[^\s]+$/i.test(href)) {
      return hold(`<a href="${href}" rel="noopener noreferrer nofollow">${inner}</a>`);
    }
    return hold(inner);
  });

  s = emphasis(s);

  // Restore placeholders (twice: link labels can contain code placeholders).
  for (let i = 0; i < 2; i++) {
    s = s.replace(SLOT_RE, (_m, n: string) => slots[Number(n)] ?? '');
  }
  return s;
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

const TABLE_SEP_RE = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

export function renderMarkdown(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i] ?? '';

    // Fenced code block (an unclosed fence runs to the end of the input).
    if (raw.trimStart().startsWith('```')) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').trimStart().startsWith('```')) {
        code.push(lines[i] ?? '');
        i++;
      }
      i++; // skip closing fence
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }

    if (raw.trim() === '') { i++; continue; }

    // Heading
    const h = raw.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = h[1]!.length;
      out.push(`<h${level}>${renderInline(h[2] ?? '')}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(raw.trim())) {
      out.push('<hr>');
      i++;
      continue;
    }

    // Table: a header row starting with "|" followed by a separator row.
    if (raw.trimStart().startsWith('|') && TABLE_SEP_RE.test((lines[i + 1] ?? '').trim()) && (lines[i + 1] ?? '').includes('-')) {
      const head = splitRow(raw);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').trimStart().startsWith('|')) {
        rows.push(splitRow(lines[i] ?? ''));
        i++;
      }
      out.push(
        '<div class="table-wrap"><table><thead><tr>' +
          head.map((c) => `<th>${renderInline(c)}</th>`).join('') +
          '</tr></thead><tbody>' +
          rows.map((r) => '<tr>' + r.map((c) => `<td>${renderInline(c)}</td>`).join('') + '</tr>').join('') +
          '</tbody></table></div>',
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(raw)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      out.push('<ul>' + items.map((t) => `<li>${renderInline(t)}</li>`).join('') + '</ul>');
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(raw)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      out.push('<ol>' + items.map((t) => `<li>${renderInline(t)}</li>`).join('') + '</ol>');
      continue;
    }

    // Blockquote (consecutive "> " lines form one quote)
    if (/^>\s?/.test(raw)) {
      const quoted: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i] ?? '')) {
        quoted.push((lines[i] ?? '').replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote><p>${renderInline(quoted.join(' '))}</p></blockquote>`);
      continue;
    }

    // Paragraph: consecutive plain lines.
    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !/^(#{1,6}\s|\s*```|\s*[-*+]\s|\s*\d+\.\s|>)/.test(lines[i] ?? '')
    ) {
      if ((lines[i] ?? '').trimStart().startsWith('|') && TABLE_SEP_RE.test((lines[i + 1] ?? '').trim())) break;
      para.push((lines[i] ?? '').trim());
      i++;
    }
    if (para.length === 0) { // safety: always make progress
      para.push(raw.trim());
      i++;
    }
    out.push(`<p>${renderInline(para.join(' '))}</p>`);
  }

  return out.join('\n');
}
