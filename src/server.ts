/**
 * Necromancer read-only web viewer.
 *
 * Serves resurrection reports from ./site/reports/ as rendered HTML.
 * Uses only Node built-ins — no exec, no spawn, no child_process anywhere.
 * Rendering lives in src/viewer/ (pure functions).
 *
 * Routes:
 *   GET /health          → 200 "ok"
 *   GET /                → card index of reports in ./site/reports/
 *   GET /reports/<name>  → rendered HTML for one report
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { renderMarkdown } from './viewer/markdown.js';
import { parseReport, type ReportCard } from './viewer/parse.js';
import { renderIndexPage, renderReportPage } from './viewer/pages.js';

export { renderMarkdown };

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
// Route handlers
// ---------------------------------------------------------------------------

async function handleHealth(res: ServerResponse): Promise<void> {
  setSecurityHeaders(res);
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('ok');
}

async function loadCards(): Promise<ReportCard[]> {
  let names: string[];
  try {
    const entries = await readdir(REPORTS_DIR, { withFileTypes: true });
    names = entries
      .filter(e => e.isFile() && REPORT_NAME_RE.test(e.name))
      .map(e => e.name);
  } catch {
    // Directory doesn't exist yet — show an empty state
    return [];
  }

  const cards: ReportCard[] = [];
  for (const name of names) {
    try {
      const summary = parseReport(await readFile(join(REPORTS_DIR, name), 'utf-8'));
      // Only real resurrection reports get a card (README.md etc. are skipped).
      if (summary.repo !== null) cards.push({ name, summary });
    } catch {
      // Unreadable file: skip it rather than fail the whole index.
    }
  }
  return cards;
}

async function handleIndex(res: ServerResponse): Promise<void> {
  setSecurityHeaders(res);
  const cards = await loadCards();
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(renderIndexPage(cards));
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

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(renderReportPage(name, content, parseReport(content)));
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
