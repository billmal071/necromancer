/**
 * Tests for src/server.ts
 *
 * Spins up the real server on its assigned port, writes fixture files into
 * ./site/reports/ for the duration of each test, then cleans up.
 *
 * No dependencies beyond vitest and Node built-ins.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { request as httpRequest } from 'node:http';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { renderMarkdown } from './server.js';

// ---------------------------------------------------------------------------
// Minimal HTTP client
// ---------------------------------------------------------------------------

interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function httpGet(port: number, path: string): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port, path, method: 'GET' },
      res => {
        let body = '';
        res.setEncoding('utf-8');
        res.on('data', (chunk: string) => { body += chunk; });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers as Record<string, string | string[] | undefined>,
            body,
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

let port: number;

beforeAll(async () => {
  // Import the server module — it starts listening immediately.
  const { server } = await import('./server.js');

  await new Promise<void>(resolve => {
    if (server.listening) {
      resolve();
      return;
    }
    server.once('listening', resolve);
  });

  const address = server.address();
  port = typeof address === 'object' && address !== null ? address.port : 3000;
});

// We deliberately do NOT close the server in afterAll — vitest exits cleanly
// and the server import is module-scoped, so there is nothing to leak.

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

const REPORTS_DIR = join(process.cwd(), 'site', 'reports');

async function writeFixture(name: string, content: string): Promise<void> {
  await mkdir(REPORTS_DIR, { recursive: true });
  await writeFile(join(REPORTS_DIR, name), content, 'utf-8');
}

async function removeFixture(name: string): Promise<void> {
  await rm(join(REPORTS_DIR, name), { force: true });
}

const VERDICT_TEXT: Record<string, string> = {
  resurrected: '**Resurrected ✅**',
  healthy: '**Already healthy ✅ (nothing needed repair)**',
  partial: '**Partial — needs attention ⚠️**',
  'still-dead': '**Still dead ❌**',
};

function reportFixture(repo: string, verdict: string): string {
  return [
    `# Resurrection Report: ${repo}`,
    '',
    '## What was dead',
    '',
    '| Phase   | Exit code |',
    '|---------|-----------|',
    '| install | ✅ 0 |',
    '| build   | ✅ 0 |',
    '| test    | ✅ 0 |',
    '',
    '**Dependency issues found:** 3',
    '',
    '## What changed',
    '',
    'No upgrade steps were executed.',
    '',
    '## Verdict',
    '',
    VERDICT_TEXT[verdict] ?? '',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// GET /health
// ---------------------------------------------------------------------------

describe('GET /health', () => {
  it('returns 200 with body "ok"', async () => {
    const r = await httpGet(port, '/health');
    expect(r.status).toBe(200);
    expect(r.body).toBe('ok');
  });

  it('sets X-Content-Type-Options: nosniff', async () => {
    const r = await httpGet(port, '/health');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });

  it('sets Referrer-Policy: no-referrer', async () => {
    const r = await httpGet(port, '/health');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
  });

  it('sets CSP with default-src none and unsafe-inline style', async () => {
    const r = await httpGet(port, '/health');
    const csp = r.headers['content-security-policy'] as string;
    expect(csp).toMatch(/default-src 'none'/);
    expect(csp).toMatch(/style-src 'unsafe-inline'/);
  });
});

// ---------------------------------------------------------------------------
// GET / — index
// ---------------------------------------------------------------------------

describe('GET / — report listing', () => {
  const fixture = 'hello-world.md';

  beforeEach(async () => {
    await writeFixture(fixture, reportFixture('acme/hello-world', 'resurrected'));
  });

  afterEach(async () => {
    await removeFixture(fixture);
  });

  it('returns 200 HTML', async () => {
    const r = await httpGet(port, '/');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
  });

  it('shows a card with repo name and badge for the fixture report', async () => {
    const r = await httpGet(port, '/');
    expect(r.body).toContain('acme/hello-world');
    expect(r.body).toContain('badge v-resurrected');
  });

  it('explains the site and that it never runs repositories', async () => {
    const r = await httpGet(port, '/');
    expect(r.body).toMatch(/never clones, installs or runs/);
  });

  it('uses no external resources or scripts', async () => {
    const r = await httpGet(port, '/');
    expect(r.body).not.toMatch(/<script|<img|<link|@import|https?:\/\/[^"' ]*\.(woff2?|css|js)/i);
  });

  it('does not list non-report markdown files', async () => {
    await writeFixture('not-a-report.md', '# Just notes\n');
    try {
      const r = await httpGet(port, '/');
      expect(r.body).not.toContain('not-a-report.md');
    } finally {
      await removeFixture('not-a-report.md');
    }
  });

  it('links to /reports/<name>', async () => {
    const r = await httpGet(port, '/');
    expect(r.body).toContain('/reports/hello-world.md');
  });

  it('sets security headers', async () => {
    const r = await httpGet(port, '/');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
  });
});

// ---------------------------------------------------------------------------
// GET /reports/<name>
// ---------------------------------------------------------------------------

describe('GET /reports/<name> — report rendering', () => {
  const fixture = 'my-report.md';

  beforeEach(async () => {
    await writeFixture(
      fixture,
      '# My Report\n\nSome text.\n\n## Section\n\n- item one\n- item two\n',
    );
  });

  afterEach(async () => {
    await removeFixture(fixture);
  });

  it('returns 200 HTML containing the heading', async () => {
    const r = await httpGet(port, '/reports/my-report.md');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.body).toContain('<h1>');
    expect(r.body).toContain('My Report');
  });

  it('returns 404 for a non-existent report', async () => {
    const r = await httpGet(port, '/reports/does-not-exist.md');
    expect(r.status).toBe(404);
  });

  it('sets security headers', async () => {
    const r = await httpGet(port, '/reports/my-report.md');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
  });
});

// ---------------------------------------------------------------------------
// Index ordering (live server)
// ---------------------------------------------------------------------------

describe('GET / — ordering', () => {
  const files: Array<[string, string, string]> = [
    ['zz-ord-dead.md', 'zzord/a-dead', 'still-dead'],
    ['zz-ord-partial.md', 'zzord/b-partial', 'partial'],
    ['zz-ord-healthy.md', 'zzord/c-healthy', 'healthy'],
    ['zz-ord-res.md', 'zzord/d-resurrected', 'resurrected'],
  ];

  beforeEach(async () => {
    for (const [f, repo, v] of files) await writeFixture(f, reportFixture(repo, v));
  });

  afterEach(async () => {
    for (const [f] of files) await removeFixture(f);
  });

  it('lists resurrected, healthy, partial, still-dead in that order', async () => {
    const r = await httpGet(port, '/');
    const pos = (s: string) => r.body.indexOf(s);
    expect(pos('zzord/d-resurrected')).toBeGreaterThan(-1);
    expect(pos('zzord/d-resurrected')).toBeLessThan(pos('zzord/c-healthy'));
    expect(pos('zzord/c-healthy')).toBeLessThan(pos('zzord/b-partial'));
    expect(pos('zzord/b-partial')).toBeLessThan(pos('zzord/a-dead'));
  });
});

describe('GET /reports/<name> — summary card', () => {
  const fixture = 'zz-card.md';

  beforeEach(async () => {
    await writeFixture(fixture, reportFixture('acme/card', 'partial'));
  });

  afterEach(async () => {
    await removeFixture(fixture);
  });

  it('has a summary card, verdict badge and back link', async () => {
    const r = await httpGet(port, '/reports/zz-card.md');
    expect(r.status).toBe(200);
    expect(r.body).toContain('class="summary"');
    expect(r.body).toContain('badge v-partial');
    expect(r.body).toContain('href="/"');
  });
});

// ---------------------------------------------------------------------------
// Raw TCP helper — bypasses http.request's path normalisation
//
// http.request (and every higher-level HTTP client built on it) calls
// url.parse / new URL internally and collapses dot-segments before writing
// the request line, so "/reports/../package.json" becomes "GET /package.json".
// To test that the SERVER rejects the raw traversal bytes we must write the
// request line ourselves over a plain TCP socket.
// ---------------------------------------------------------------------------

interface RawResponse {
  status: number;
  body: string;
}

function rawGet(port: number, rawPath: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    import('node:net').then(({ createConnection }) => {
      const socket = createConnection({ host: '127.0.0.1', port }, () => {
        // Write a minimal HTTP/1.1 request with the path byte-for-byte
        socket.write(
          `GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`,
        );
      });

      let raw = '';
      socket.setEncoding('utf-8');
      socket.on('data', (chunk: string) => { raw += chunk; });
      socket.on('end', () => {
        // Parse status line: "HTTP/1.1 NNN ..."
        const statusLine = raw.split('\r\n')[0] ?? '';
        const match = statusLine.match(/HTTP\/\d+\.\d+\s+(\d+)/);
        const status = match ? parseInt(match[1]!, 10) : 0;
        // Body is everything after the blank line
        const bodyStart = raw.indexOf('\r\n\r\n');
        const body = bodyStart >= 0 ? raw.slice(bodyStart + 4) : '';
        resolve({ status, body });
      });
      socket.on('error', reject);
    }).catch(reject);
  });
}

// ---------------------------------------------------------------------------
// Path traversal prevention
// ---------------------------------------------------------------------------

describe('Path traversal prevention', () => {
  // Use rawGet for dot-segment cases: http.request normalises "../" away
  // before it even leaves the process, so the server would never see the
  // traversal bytes.  rawGet writes the request line verbatim.
  it('rejects ../ in the report name (400 or 404, never 200)', async () => {
    const r = await rawGet(port, '/reports/../package.json');
    expect(r.status).not.toBe(200);
    expect(r.body).not.toContain('"name"'); // must not leak package.json content
  });

  it('rejects encoded %2e%2e%2f (400)', async () => {
    // %2e%2e%2f is not a dot-segment so http.request does NOT normalise it;
    // rawGet is used for consistency and to be certain.
    const r = await rawGet(port, '/reports/%2e%2e%2fpackage.json');
    expect(r.status).toBe(400);
  });

  it('rejects double-encoded %252e%252e%252f (400)', async () => {
    const r = await rawGet(port, '/reports/%252e%252e%252fpackage.json');
    expect(r.status).toBe(400);
  });

  it('rejects names with null bytes %00 (400)', async () => {
    const r = await httpGet(port, '/reports/evil%00.md');
    expect(r.status).toBe(400);
  });

  it('rejects names with spaces (400)', async () => {
    const r = await httpGet(port, '/reports/bad%20name.md');
    expect(r.status).toBe(400);
  });

  it('two-segment paths under /reports/ return 400 or 404 (never 200)', async () => {
    // /reports/subdir/evil.md does not match the single-segment route
    const r = await httpGet(port, '/reports/subdir/evil.md');
    expect([400, 404]).toContain(r.status);
  });
});

// ---------------------------------------------------------------------------
// HTML escaping (live server)
// ---------------------------------------------------------------------------

describe('HTML escaping via server', () => {
  const fixture = 'xss-test.md';

  beforeEach(async () => {
    await writeFixture(
      fixture,
      '# Test\n\n<script>alert("xss")</script>\n\nSome & text with <tags>.\n',
    );
  });

  afterEach(async () => {
    await removeFixture(fixture);
  });

  it('does not emit raw <script> tags', async () => {
    const r = await httpGet(port, '/reports/xss-test.md');
    expect(r.status).toBe(200);
    expect(r.body).not.toContain('<script>');
  });

  it('emits &lt;script&gt; instead', async () => {
    const r = await httpGet(port, '/reports/xss-test.md');
    expect(r.body).toContain('&lt;script&gt;');
  });

  it('escapes ampersands', async () => {
    const r = await httpGet(port, '/reports/xss-test.md');
    expect(r.body).toContain('&amp;');
  });
});

// ---------------------------------------------------------------------------
// renderMarkdown unit tests (no network)
// ---------------------------------------------------------------------------

describe('renderMarkdown — unit tests', () => {
  it('escapes < > & in plain paragraphs', () => {
    const html = renderMarkdown('<b>bold</b> & "quotes"');
    expect(html).toContain('&lt;b&gt;');
    expect(html).toContain('&amp;');
    expect(html).not.toContain('<b>');
  });

  it('renders h1', () => {
    expect(renderMarkdown('# Hello World')).toContain('<h1>Hello World</h1>');
  });

  it('renders h2', () => {
    expect(renderMarkdown('## Sub heading')).toContain('<h2>Sub heading</h2>');
  });

  it('renders h3', () => {
    expect(renderMarkdown('### Deep')).toContain('<h3>Deep</h3>');
  });

  it('renders an unordered list', () => {
    const html = renderMarkdown('- one\n- two\n- three');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<li>three</li>');
    expect(html).toContain('</ul>');
  });

  it('renders a fenced code block and escapes content', () => {
    const html = renderMarkdown('```\n<script>alert(1)</script>\n```');
    expect(html).toContain('<pre><code>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('renders bold **text**', () => {
    expect(renderMarkdown('**bold**')).toContain('<strong>bold</strong>');
  });

  it('renders italic *text*', () => {
    expect(renderMarkdown('*italic*')).toContain('<em>italic</em>');
  });

  it('renders a markdown table', () => {
    const md = '| A | B |\n|---|---|\n| 1 | 2 |';
    const html = renderMarkdown(md);
    expect(html).toContain('<table>');
    expect(html).toContain('<th>A</th>');
    expect(html).toContain('<td>1</td>');
    expect(html).toContain('<td>2</td>');
  });

  it('escapes <script> inside a code block', () => {
    const html = renderMarkdown('```\n<script>evil()</script>\n```');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('renders a blockquote', () => {
    const html = renderMarkdown('> Some quote');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('Some quote');
  });
});
