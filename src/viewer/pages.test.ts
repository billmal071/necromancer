import { describe, it, expect } from 'vitest';
import { renderIndexPage, renderReportPage, badge } from './pages.js';
import type { ReportCard, ReportSummary } from './parse.js';

const summary = (over: Partial<ReportSummary> = {}): ReportSummary => ({
  repo: 'a/b', verdict: 'resurrected', dependencyIssues: 2, tests: 'passing', upgradesTried: 1, repoAgeMonths: 40, ...over,
});

describe('badge', () => {
  it.each(['resurrected', 'healthy', 'partial', 'still-dead'] as const)('renders %s with a text label', (v) => {
    expect(badge(v)).toContain(`v-${v}`);
    expect(badge(v)).toMatch(/>[A-Za-z ]+<\/span>/);
  });
  it('renders unknown for null', () => {
    expect(badge(null)).toContain('v-unknown');
  });
});

describe('renderIndexPage', () => {
  it('shows the explainer and the never-runs note', () => {
    const html = renderIndexPage([]);
    expect(html).toContain('revives abandoned Node.js repositories');
    expect(html).toContain('never clones, installs or runs');
    expect(html).toContain('No reports yet');
  });

  it('renders cards in verdict order', () => {
    const cards: ReportCard[] = [
      { name: 'dead.md', summary: summary({ repo: 'x/dead', verdict: 'still-dead' }) },
      { name: 'res.md', summary: summary({ repo: 'x/res', verdict: 'resurrected' }) },
    ];
    const html = renderIndexPage(cards);
    expect(html.indexOf('x/res')).toBeLessThan(html.indexOf('x/dead'));
    expect(html).toContain('href="/reports/res.md"');
    expect(html).toContain('2 dependency issues · tests passing · 1 upgrade tried');
  });

  it('escapes repo names taken from the markdown', () => {
    const html = renderIndexPage([{ name: 'a.md', summary: summary({ repo: '<script>alert(1)</script>' }) }]);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('is self-contained: inline CSS only', () => {
    const html = renderIndexPage([]);
    expect(html).toContain('<style>');
    expect(html).not.toMatch(/<script|<img|<link|<iframe|@import|url\(/i);
    expect(html).not.toMatch(/https?:\/\//);
  });
});

describe('renderReportPage', () => {
  it('has a back link, summary card, badge and rendered body', () => {
    const html = renderReportPage('a.md', '# Title\n\n- x', summary({ verdict: 'partial' }));
    expect(html).toContain('href="/"');
    expect(html).toContain('class="summary"');
    expect(html).toContain('v-partial');
    expect(html).toContain('<h1>Title</h1>');
  });

  it('neutralises script tags and javascript: links in the body', () => {
    const html = renderReportPage(
      'a.md',
      '<script>alert(1)</script>\n\n[x](javascript:alert(1))',
      summary(),
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:alert(1)"');
    expect(html).not.toMatch(/href="javascript/i);
  });

  it('escapes the title when the repo is missing', () => {
    const html = renderReportPage('weird.md', 'x', summary({ repo: '"><script>' }));
    expect(html).not.toContain('<script>');
  });
});
