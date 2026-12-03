/**
 * Parse the Markdown produced by src/report/render.ts into a small summary
 * for the index cards and the report page header. Pure functions, no I/O.
 * Nothing is guessed: a field that cannot be found is null / 0 / 'none'.
 */

export type ViewerVerdict = 'resurrected' | 'healthy' | 'partial' | 'still-dead';
export type TestStatus = 'passing' | 'failing' | 'none';

export interface ReportSummary {
  /** "owner/repo" from the title, or null when this is not a resurrection report. */
  repo: string | null;
  verdict: ViewerVerdict | null;
  dependencyIssues: number;
  tests: TestStatus;
  upgradesTried: number;
  repoAgeMonths: number | null;
  /** True when the verdict section says AI-assisted edits were needed. */
  aiAssisted?: boolean;
}

export interface ReportCard {
  /** File name, e.g. "owner--repo.md". */
  name: string;
  summary: ReportSummary;
}

/** Return the body of a "## <title>" section (up to the next "## "), or "". */
function section(md: string, title: string): string {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === `## ${title}`);
  if (start < 0) return '';
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i] ?? '')) break;
    body.push(lines[i] ?? '');
  }
  return body.join('\n');
}

function parseVerdict(verdictSection: string): ViewerVerdict | null {
  const t = verdictSection.toLowerCase();
  if (t.includes('already healthy')) return 'healthy';
  if (t.includes('still dead')) return 'still-dead';
  if (t.includes('partial')) return 'partial';
  if (t.includes('resurrected')) return 'resurrected';
  return null;
}

export function parseReport(md: string): ReportSummary {
  const text = md.replace(/\r\n?/g, '\n');

  const title = text.match(/^# Resurrection Report:\s*(.+?)\s*$/m);
  const repo = title ? (title[1] ?? null) : null;

  const dead = section(text, 'What was dead');
  const changed = section(text, 'What changed');
  const verdictText = section(text, 'Verdict');
  const verdict = parseVerdict(verdictText);
  const aiAssisted = verdict === 'resurrected' && /ai-assisted/i.test(verdictText);

  const issues = dead.match(/\*\*Dependency issues found:\*\*\s*(\d+)/);
  const age = dead.match(/\*\*Repo age:\*\*\s*~?(\d+)/);

  let tests: TestStatus = 'none';
  const testRow = dead.match(/^\|\s*test\s*\|[^\d\n]*(\d+)/m);
  if (testRow) tests = Number(testRow[1]) === 0 ? 'passing' : 'failing';

  const upgradesTried = (changed.match(/^###\s+(?:.+:\s+.+\s→\s.+|replac(?:ed|ing)\s.+)$/gm) ?? []).length;

  return {
    repo,
    verdict,
    dependencyIssues: issues ? Number(issues[1]) : 0,
    tests,
    upgradesTried,
    repoAgeMonths: age ? Number(age[1]) : null,
    aiAssisted,
  };
}

export function summaryLine(s: ReportSummary): string {
  const n = s.dependencyIssues;
  const u = s.upgradesTried;
  return [
    `${n} dependency ${n === 1 ? 'issue' : 'issues'}`,
    s.tests === 'none' ? 'no tests run' : `tests ${s.tests}`,
    `${u} ${u === 1 ? 'upgrade' : 'upgrades'} tried`,
  ].join(' · ');
}

const VERDICT_ORDER: Record<ViewerVerdict, number> = {
  resurrected: 0,
  healthy: 1,
  partial: 2,
  'still-dead': 3,
};

function rank(v: ViewerVerdict | null): number {
  return v === null ? 4 : VERDICT_ORDER[v];
}

/** Resurrected first, then healthy, partial, still-dead, unknown; ties by repo name. */
export function compareCards(a: ReportCard, b: ReportCard): number {
  const r = rank(a.summary.verdict) - rank(b.summary.verdict);
  if (r !== 0) return r;
  const an = (a.summary.repo ?? a.name).toLowerCase();
  const bn = (b.summary.repo ?? b.name).toLowerCase();
  return an < bn ? -1 : an > bn ? 1 : 0;
}

export function sortCards(cards: readonly ReportCard[]): ReportCard[] {
  return [...cards].sort(compareCards);
}
