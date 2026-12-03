# Viewer – Design

## Modules
| File | Responsibility | I/O |
|---|---|---|
| `src/viewer/markdown.ts` | `esc()`, `renderMarkdown()`. Escape first, then add markup. | none |
| `src/viewer/parse.ts` | `parseReport(md)` → `ReportSummary`; `compareCards`, `sortCards`. | none |
| `src/viewer/pages.ts` | `CSS`, `layout()`, `renderIndexPage()`, `renderReportPage()`, badge. | none |
| `src/server.ts` | Routing, headers, filename checks, reading files. Re-exports `renderMarkdown`. | fs read |

All viewer modules are pure so they can be tested without a server.

## Parsing (`parseReport`)
Source is the Markdown produced by `src/report/render.ts`.
- `repo`: `# Resurrection Report: <repo>`; `null` if absent (not a report).
- `verdict`: text of the `## Verdict` section: contains "Resurrected" → resurrected,
  "Already healthy" → healthy, "Partial" → partial, "Still dead" → still-dead, else `null`.
- `dependencyIssues`: `**Dependency issues found:** N`, else 0.
- `tests`: `test` row of the first table under `## What was dead`:
  exit 0 → `passing`, non-zero → `failing`, no row → `none`.
- `upgradesTried`: count of `### pkg: a → b` headings under `## What changed`.
- `repoAgeMonths`: `**Repo age:** ~N months`, else `null`.
- `summaryLine()`: "21 dependency issues · tests passing · 0 upgrades tried".

## Renderer
Line-based block parser. Inline pass: strip NUL, escape, lift code spans to
placeholders, apply bold/italic, then links. A link becomes `<a>` only when the
(escaped) URL starts with `http://` or `https://`; otherwise only the label text is
emitted. Anchors get `rel="noopener noreferrer nofollow"`. Underscore italics need
non-word boundaries so `snake_case_names` are left alone.

## Pages
Dark palette (bg `#0f1115`, text `#e6e8ee`, muted `#a3a9b8`), system font stack,
CSS grid for cards, `max-width` container, tables scroll horizontally on small screens.
Badge colours (all text on background at AA or better):
resurrected green, healthy blue, partial amber, still-dead red, unknown grey.

## Security
- Same `SECURITY_HEADERS` on every response. No scripts, so CSP stays unchanged.
- Report names validated by `REPORT_NAME_RE`, then `resolve()` containment, then `basename()`.
- Index only reads files in `REPORTS_DIR` that match `REPORT_NAME_RE`.
- Markdown values reaching HTML are always passed through `esc()`; hrefs are scheme-checked.
