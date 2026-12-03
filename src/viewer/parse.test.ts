import { describe, it, expect } from 'vitest';
import { parseReport, summaryLine, sortCards, type ReportCard, type ReportSummary } from './parse.js';

const HEALTHY = `# Resurrection Report: ericf/express-slash

Generated from autopsy taken at: 2026-12-01T15:42:51.097Z

## What was dead

- **Repo:** https://github.com/ericf/express-slash
- **Repo age:** ~151 months

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ✅ 0 |

**Dependency issues found:** 21

## What changed

No upgrade steps were executed.
## What still needs a human

## Verdict

**Already healthy ✅ (nothing needed repair)**`;

const PARTIAL = `# Resurrection Report: a/b

## What was dead

- **Repo age:** ~12 months

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ❌ 1 |
| test    | ❌ 2 |

**Dependency issues found:** 1

## What changed

### lodash: 3.0.0 → 4.17.21

**Reason:** advisory (high)

| Phase   | Exit code |
|---------|-----------|
| install | ✅ 0 |
| build   | ✅ 0 |
| test    | ❌ 1 |

### minimist: 0.0.8 → 1.2.8

## Verdict

**Partial — needs attention ⚠️**`;

describe('parseReport', () => {
  it('parses a healthy report', () => {
    expect(parseReport(HEALTHY)).toEqual({
      repo: 'ericf/express-slash',
      verdict: 'healthy',
      dependencyIssues: 21,
      tests: 'passing',
      upgradesTried: 0,
      repoAgeMonths: 151,
      aiAssisted: false,
    });
  });

  it('parses a partial report with failing tests and upgrades', () => {
    const s = parseReport(PARTIAL);
    expect(s.verdict).toBe('partial');
    expect(s.tests).toBe('failing');
    expect(s.upgradesTried).toBe(2);
    expect(s.dependencyIssues).toBe(1);
    expect(s.repoAgeMonths).toBe(12);
  });

  it('does not count step tables as the autopsy test result', () => {
    const md = PARTIAL.replace('| test    | ❌ 2 |\n', '');
    expect(parseReport(md).tests).toBe('none');
  });

  it.each([
    ['**Resurrected ✅**', 'resurrected'],
    ['**Already healthy ✅ (nothing needed repair)**', 'healthy'],
    ['**Partial — needs attention ⚠️**', 'partial'],
    ['**Still dead ❌**', 'still-dead'],
  ])('maps verdict text %s', (text, expected) => {
    expect(parseReport(`# Resurrection Report: x/y\n\n## Verdict\n\n${text}\n`).verdict).toBe(expected);
  });

  it('returns nulls and zeros when fields are missing', () => {
    expect(parseReport('# Hello\n\nworld')).toEqual({
      repo: null,
      verdict: null,
      dependencyIssues: 0,
      tests: 'none',
      upgradesTried: 0,
      repoAgeMonths: null,
      aiAssisted: false,
    });
  });

  it('does not guess a verdict from other sections', () => {
    const md = '# Resurrection Report: x/y\n\n## What changed\n\nResurrected everything\n';
    expect(parseReport(md).verdict).toBeNull();
  });

  it('handles CRLF line endings', () => {
    expect(parseReport(HEALTHY.replace(/\n/g, '\r\n')).verdict).toBe('healthy');
  });
});

describe('summaryLine', () => {
  const base: ReportSummary = {
    repo: 'a/b', verdict: 'partial', dependencyIssues: 2, tests: 'failing', upgradesTried: 3, repoAgeMonths: null,
  };

  it('describes issues, tests and upgrades', () => {
    expect(summaryLine(base)).toBe('2 dependency issues · tests failing · 3 upgrades tried');
  });

  it('uses singular forms and handles no tests', () => {
    expect(summaryLine({ ...base, dependencyIssues: 1, tests: 'none', upgradesTried: 1 })).toBe(
      '1 dependency issue · no tests run · 1 upgrade tried',
    );
  });
});

describe('sortCards', () => {
  const card = (name: string, repo: string | null, verdict: ReportSummary['verdict']): ReportCard => ({
    name,
    summary: { repo, verdict, dependencyIssues: 0, tests: 'none', upgradesTried: 0, repoAgeMonths: null },
  });

  it('orders resurrected, healthy, partial, still-dead, unknown', () => {
    const sorted = sortCards([
      card('1.md', 'a/unknown', null),
      card('2.md', 'a/dead', 'still-dead'),
      card('3.md', 'a/partial', 'partial'),
      card('4.md', 'a/healthy', 'healthy'),
      card('5.md', 'a/res', 'resurrected'),
    ]);
    expect(sorted.map((c) => c.summary.verdict)).toEqual([
      'resurrected', 'healthy', 'partial', 'still-dead', null,
    ]);
  });

  it('breaks ties by repo name and does not mutate the input', () => {
    const input = [card('b.md', 'z/z', 'healthy'), card('a.md', 'a/a', 'healthy')];
    const sorted = sortCards(input);
    expect(sorted.map((c) => c.name)).toEqual(['a.md', 'b.md']);
    expect(input[0]!.name).toBe('b.md');
  });
});

describe('AI-assisted verdicts', () => {
  const base = (verdict: string) => `# Resurrection Report: a/b\n\n## What was dead\n\n- **Repo:** x\n\n## Verdict\n\n${verdict}\n`;
  it('flags a resurrected report that needed AI-assisted edits', () => {
    const s = parseReport(base('**Resurrected ✅** (resurrected with AI-assisted edits: not a dependency-only result.)'));
    expect(s.verdict).toBe('resurrected');
    expect(s.aiAssisted).toBe(true);
  });
  it('does not flag a dependency-only resurrection', () => {
    expect(parseReport(base('**Resurrected ✅**')).aiAssisted).toBe(false);
  });
});

describe('upgradesTried counts replace steps too', () => {
  it('counts a replaced-package step', () => {
    const md = '# Resurrection Report: a/b\n\n## What was dead\n\n- **Repo:** x\n\n## What changed\n\n### replaced uglifyjs with uglify-js@2.8.29 (tier 1)\n\ntext\n\n### lodash: 3.0.0 → 3.10.1 (tier 1, installed 3.10.1)\n\n## Verdict\n\n**Resurrected ✅**\n';
    expect(parseReport(md).upgradesTried).toBe(2);
  });
});
