/**
 * Necromancer read-only web viewer.
 *
 * Serves resurrection reports from ./site/reports/ as rendered HTML.
 * Uses only Node built-ins — no exec, no spawn, no child_process anywhere.
 *
 * Routes:
 *   GET /health          → 200 "ok"
 *   GET /                → HTML index of .md files in ./site/reports/
 *   GET /reports/<name>  → rendered HTML for one report
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const PORT = Number(process.env['PORT'] ?? 3000);

/**
 * The only directory reports are ever read from.
 * resolve() makes it absolute so the containment check below is reliable.
 */
const REPORTS_DIR = resolve('site/reports');

/**
 * Allowlist: report names must be pure alphanumeric + hyphens/underscores,
 * ending with .md.  No dots other than the final one, no slashes, no spaces.
 */
const REPORT_NAME_RE = /^[A-Za-z0-9_-]+\.md$/;

// ---------------------------------------------------------------------------
// Security headers
// ---------------------------------------------------------------------------

const SECURITY_HEADERS: Record<string, string> = {
  // Permit only inline styles (needed for the minimal page decoration);
  // block everything else including scripts, images, fonts, frames.
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function setSecurityHeaders(res: ServerResponse): void {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(k, v);
  }
}

// ---------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------

/** Escape the five characters that can break HTML text / attribute values. */
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;line-height:1.6;color:#222}
  h1{border-bottom:2px solid #ccc;padding-bottom:.4rem}
  h2{border-bottom:1px solid #eee;padding-bottom:.2rem}
  pre{background:#f6f6f6;padding:1rem;overflow-x:auto;border-radius:4px}
  code{font-family:monospace}
  table{border-collapse:collapse;width:100%}
  th,td{border:1px solid #ddd;padding:.4rem .8rem;text-align:left}
  th{background:#f0f0f0}
  a{color:#0366d6}
  nav{margin-bottom:1.5rem}
</style>
</head>
<body>
${body}
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Minimal Markdown → HTML renderer
// (handles headings, unordered lists, tables, fenced code blocks, paragraphs)
// All text is HTML-escaped before output — no raw passthrough.
// ---------------------------------------------------------------------------

/** Render inline markdown: bold, italic, inline code, links. */
function renderInline(text: string): string {
  // Escape first so we work only with safe text.
  let s = esc(text);

  // Inline code (keep escaped content inside <code>)
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');

  // Bold **text** or __text__
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__(.+?)__/g, '<strong>$1</strong>');

  // Italic *text* or _text_
  s = s.replace(/\*(.+?)\*/g, '<em>$1</em>');
  s = s.replace(/_(.+?)_/g, '<em>$1</em>');

  // Links [label](url) — url is already escaped
  s = s.replace(/\[([^\]]*)\]\(([^)]*)\)/g, '<a href="$2">$1</a>');

  return s;
}

export function renderMarkdown(md: string): string {
  const lines = md.split('\n');
  const html: string[] = [];

  let inCode = false;
  let codeLines: string[] = [];
  let inList = false;
  let inTable = false;
  let tableHeaderDone = false;

  const closeList = () => {
    if (inList) { html.push('</ul>'); inList = false; }
  };
  const closeTable = () => {
    if (inTable) { html.push('</tbody></table>'); inTable = false; tableHeaderDone = false; }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';

    // ── Fenced code block ──────────────────────────────────────────────────
    if (raw.trimStart().startsWith('```')) {
      if (!inCode) {
        closeList();
        closeTable();
        inCode = true;
        codeLines = [];
      } else {
        // End of block — escape content
        html.push(`<pre><code>${esc(codeLines.join('\n'))}</code></pre>`);
        inCode = false;
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(raw);
      continue;
    }

    // ── Blank line ─────────────────────────────────────────────────────────
    if (raw.trim() === '') {
      closeList();
      closeTable();
      continue;
    }

    // ── Headings ──────────────────────────────────────────────────────────
    const headingMatch = raw.match(/^(#{1,6})\s+(.*)/);
    if (headingMatch) {
      closeList();
      closeTable();
      const level = headingMatch[1]!.length;
      const text  = headingMatch[2] ?? '';
      html.push(`<h${level}>${renderInline(text)}</h${level}>`);
      continue;
    }

    // ── Horizontal rule (---, ***) ────────────────────────────────────────
    if (/^[-*]{3,}\s*$/.test(raw.trim())) {
      closeList();
      closeTable();
      html.push('<hr>');
      continue;
    }

    // ── Table row (contains |) ────────────────────────────────────────────
    if (raw.includes('|')) {
      // Separator row like |---|---|  → marks end of header
      if (/^\|?[\s\-|:]+\|?\s*$/.test(raw)) {
        if (inTable && !tableHeaderDone) {
          html.push('</thead><tbody>');
          tableHeaderDone = true;
        }
        continue;
      }

      closeList();

      const cells = raw
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map(c => c.trim());

      if (!inTable) {
        html.push('<table><thead><tr>');
        for (const c of cells) html.push(`<th>${renderInline(c)}</th>`);
        html.push('</tr>');
        inTable = true;
        tableHeaderDone = false;
      } else {
        html.push('<tr>');
        for (const c of cells) html.push(`<td>${renderInline(c)}</td>`);
        html.push('</tr>');
      }
      continue;
    }

    closeTable();

    // ── Unordered list items (-, *, +) ────────────────────────────────────
    const listMatch = raw.match(/^(\s*)[-*+]\s+(.*)/);
    if (listMatch) {
      if (!inList) { html.push('<ul>'); inList = true; }
      html.push(`<li>${renderInline(listMatch[2] ?? '')}</li>`);
      continue;
    }

    // ── Ordered list items ────────────────────────────────────────────────
    const orderedMatch = raw.match(/^(\s*)\d+\.\s+(.*)/);
    if (orderedMatch) {
      closeList();
      html.push(`<p>${renderInline(orderedMatch[2] ?? '')}</p>`);
      continue;
    }

    // ── Paragraph / blockquote ────────────────────────────────────────────
    closeList();
    if (raw.startsWith('> ')) {
      html.push(`<blockquote><p>${renderInline(raw.slice(2))}</p></blockquote>`);
    } else {
      html.push(`<p>${renderInline(raw)}</p>`);
    }
  }

  // Close any open blocks
  if (inCode) {
    html.push(`<pre><code>${esc(codeLines.join('\n'))}</code></pre>`);
  }
  closeList();
  closeTable();

  return html.join('\n');
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

async function handleHealth(res: ServerResponse): Promise<void> {
  setSecurityHeaders(res);
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('ok');
}

async function handleIndex(res: ServerResponse): Promise<void> {
  setSecurityHeaders(res);

  let names: string[];
  try {
    const entries = await readdir(REPORTS_DIR, { withFileTypes: true });
    names = entries
      .filter(e => e.isFile() && e.name.endsWith('.md'))
      .map(e => e.name)
      .sort();
  } catch {
    // Directory doesn't exist yet — show an empty state
    names = [];
  }

  const listItems =
    names.length === 0
      ? '<p>No reports yet. Run the CLI to generate one.</p>'
      : '<ul>\n' +
        names
          .map(n => `  <li><a href="/reports/${esc(n)}">${esc(n)}</a></li>`)
          .join('\n') +
        '\n</ul>';

  const body = `<h1>Necromancer — Reports</h1>\n<nav>${listItems}</nav>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(page('Necromancer Reports', body));
}

async function handleReport(name: string, res: ServerResponse): Promise<void> {
  setSecurityHeaders(res);

  // 1. Allowlist check — rejects any name that isn't [A-Za-z0-9_-].md
  if (!REPORT_NAME_RE.test(name)) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Invalid report name');
    return;
  }

  // 2. Containment check — resolve the final path and confirm it stays inside
  //    REPORTS_DIR even after any OS-level path normalisation.
  const candidate = resolve(join(REPORTS_DIR, name));
  if (!candidate.startsWith(REPORTS_DIR + '/') && candidate !== REPORTS_DIR) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Invalid report name');
    return;
  }

  // 3. basename() as final safety belt — the file must have the same name as
  //    requested (guards against encoded separators that survive resolve).
  if (basename(candidate) !== name) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Invalid report name');
    return;
  }

  let content: string;
  try {
    content = await readFile(candidate, 'utf-8');
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Report not found');
    return;
  }

  const title = name.replace(/\.md$/, '');
  const body  =
    `<nav><a href="/">← All reports</a></nav>\n` +
    `<article>\n${renderMarkdown(content)}\n</article>`;

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(page(title, body));
}

// ---------------------------------------------------------------------------
// Request dispatcher
// ---------------------------------------------------------------------------

async function dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Strip query string for routing purposes
  const url  = req.url ?? '/';
  const path = url.split('?')[0] ?? '/';

  if (req.method !== 'GET') {
    setSecurityHeaders(res);
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('Method not allowed');
    return;
  }

  if (path === '/health') {
    return handleHealth(res);
  }

  if (path === '/') {
    return handleIndex(res);
  }

  // /reports/<name>
  const reportMatch = path.match(/^\/reports\/([^/]+)$/);
  if (reportMatch) {
    return handleReport(reportMatch[1] ?? '', res);
  }

  setSecurityHeaders(res);
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

const server = createServer((req, res) => {
  dispatch(req, res).catch(err => {
    console.error('Unhandled error:', err);
    if (!res.headersSent) {
      setSecurityHeaders(res);
      res.writeHead(500, { 'Content-Type': 'text/plain' });
    }
    res.end('Internal server error');
  });
});

server.listen(PORT, () => {
  console.log(`Necromancer server listening on port ${PORT}`);
});

export { server };
