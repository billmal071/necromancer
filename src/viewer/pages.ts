/**
 * HTML pages for the read-only viewer. Pure functions: strings in, string out.
 * Inline CSS only. No scripts, external fonts, images or CDNs.
 * Every dynamic value is passed through esc().
 */
import { esc, renderMarkdown } from './markdown.js';
import {
  sortCards,
  summaryLine,
  type ReportCard,
  type ReportSummary,
  type ViewerVerdict,
} from './parse.js';

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#0f1115;color:#e6e8ee;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.6}
.wrap{max-width:900px;margin:0 auto;padding:1.5rem 1rem 3rem}
a{color:#8cc8ff}
a:hover{color:#b9ddff}
a:focus-visible{outline:2px solid #ffd479;outline-offset:2px;border-radius:2px}
header.site{border-bottom:1px solid #2a2f3a;margin-bottom:1.5rem;padding-bottom:1rem}
header.site h1{margin:0 0 .4rem;font-size:1.8rem}
header.site p{margin:.3rem 0;color:#c4c9d6}
.note{background:#171b24;border-left:4px solid #8cc8ff;padding:.6rem .9rem;border-radius:4px;color:#e6e8ee}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:1rem;list-style:none;padding:0;margin:0}
.card{display:block;background:#171b24;border:1px solid #2a2f3a;border-radius:8px;padding:1rem;color:inherit;text-decoration:none;height:100%}
a.card:hover{border-color:#8cc8ff}
.card h2{margin:.5rem 0 .3rem;font-size:1.05rem;overflow-wrap:anywhere;color:#e6e8ee}
.card p{margin:0;color:#c4c9d6;font-size:.9rem}
.badge{display:inline-block;padding:.15rem .6rem;border-radius:999px;font-size:.8rem;font-weight:700;letter-spacing:.02em;border:1px solid}
.v-resurrected{background:#12351f;color:#8ff0b0;border-color:#2c6b44}
.v-healthy{background:#12283f;color:#9fd1ff;border-color:#2f5a86}
.v-partial{background:#3a2c0a;color:#ffd479;border-color:#7a5c14}
.v-still-dead{background:#3d1518;color:#ffa8b0;border-color:#8a2f37}
.v-unknown{background:#262a33;color:#d0d4de;border-color:#4a5060}
.summary{background:#171b24;border:1px solid #2a2f3a;border-radius:8px;padding:1rem 1.2rem;margin:1rem 0 1.5rem}
.summary h2{margin:.5rem 0}
.summary dl{display:grid;grid-template-columns:max-content 1fr;gap:.2rem 1rem;margin:.5rem 0 0}
.summary dt{color:#a3a9b8}
.summary dd{margin:0}
nav.back{margin-bottom:1rem}
article h1{font-size:1.6rem;border-bottom:1px solid #2a2f3a;padding-bottom:.4rem}
article h2{font-size:1.3rem;border-bottom:1px solid #20242d;padding-bottom:.2rem;margin-top:2rem}
article h3{font-size:1.1rem}
article p,article li{overflow-wrap:anywhere}
pre{background:#0a0c10;border:1px solid #2a2f3a;padding:1rem;overflow-x:auto;border-radius:6px}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em}
:not(pre)>code{background:#232834;padding:.1rem .3rem;border-radius:4px}
.table-wrap{overflow-x:auto}
table{border-collapse:collapse;min-width:50%}
th,td{border:1px solid #2a2f3a;padding:.4rem .8rem;text-align:left}
th{background:#1d222c}
blockquote{margin:1rem 0;padding:.1rem 1rem;border-left:4px solid #7a5c14;background:#171b24}
hr{border:0;border-top:1px solid #2a2f3a}
footer{margin-top:2rem;color:#a3a9b8;font-size:.85rem}
@media (max-width:480px){.wrap{padding:1rem .75rem 2rem}header.site h1{font-size:1.4rem}}
`;

export function layout(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
${body}
</div>
</body>
</html>`;
}

const BADGE_LABEL: Record<ViewerVerdict, string> = {
  resurrected: 'Resurrected',
  healthy: 'Healthy',
  partial: 'Partial',
  'still-dead': 'Still dead',
};

export function badge(verdict: ViewerVerdict | null, aiAssisted = false): string {
  if (verdict === null) return '<span class="badge v-unknown">Unknown</span>';
  const label = aiAssisted && verdict === 'resurrected' ? 'Resurrected (AI-assisted)' : BADGE_LABEL[verdict];
  return `<span class="badge v-${verdict}">${label}</span>`;
}

export function renderIndexPage(cards: readonly ReportCard[]): string {
  const sorted = sortCards(cards);

  const list =
    sorted.length === 0
      ? '<p>No reports yet. Run the CLI to generate one.</p>'
      : '<ul class="cards">\n' +
        sorted
          .map((c) => {
            const repo = c.summary.repo ?? c.name;
            return (
              `<li><a class="card" href="/reports/${esc(c.name)}">` +
              `${badge(c.summary.verdict, c.summary.aiAssisted === true)}` +
              `<h2>${esc(repo)}</h2>` +
              `<p>${esc(summaryLine(c.summary))}</p>` +
              `</a></li>`
            );
          })
          .join('\n') +
        '\n</ul>';

  const body =
    `<header class="site">\n` +
    `<h1>Necromancer</h1>\n` +
    `<p>Necromancer revives abandoned Node.js repositories. It clones a public repo, runs an autopsy (install, build, tests, dependency audit), applies the smallest set of upgrades that turns the build green, and writes an honest resurrection report.</p>\n` +
    `<p class="note">This site only shows reports that were generated earlier. It never clones, installs or runs any repository.</p>\n` +
    `</header>\n` +
    `<main>\n${list}\n</main>`;

  return layout('Necromancer: resurrection reports', body);
}

function summaryCard(s: ReportSummary): string {
  const tests =
    s.tests === 'none' ? 'not run' : s.tests === 'passing' ? 'passing' : 'failing';
  const age = s.repoAgeMonths === null ? 'unknown' : `about ${s.repoAgeMonths} months`;
  return (
    `<section class="summary" aria-label="Report summary">\n` +
    `${badge(s.verdict, s.aiAssisted === true)}\n` +
    `<h2>${esc(s.repo ?? 'Report')}</h2>\n` +
    `<p>${esc(summaryLine(s))}</p>\n` +
    `<dl>` +
    `<dt>Dependency issues</dt><dd>${s.dependencyIssues}</dd>` +
    `<dt>Tests</dt><dd>${esc(tests)}</dd>` +
    `<dt>Upgrades tried</dt><dd>${s.upgradesTried}</dd>` +
    `<dt>Repo age</dt><dd>${esc(age)}</dd>` +
    `</dl>\n` +
    `</section>`
  );
}

export function renderReportPage(name: string, markdown: string, summary: ReportSummary): string {
  const title = summary.repo ?? name.replace(/\.md$/, '');
  const body =
    `<nav class="back"><a href="/">← All reports</a></nav>\n` +
    `${summaryCard(summary)}\n` +
    `<article>\n${renderMarkdown(markdown)}\n</article>\n` +
    `<footer>Read-only view of a pre-generated report. Nothing here was run by this site.</footer>`;
  return layout(`${title}: Necromancer report`, body);
}
