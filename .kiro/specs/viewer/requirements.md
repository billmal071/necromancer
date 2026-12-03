# Viewer – Requirements

The read-only web viewer (`src/server.ts`, `src/viewer/*`) serves pre-generated
reports from `site/reports/`. It never runs a repository, never spawns a process.
Rules come from `.kiro/steering/product.md` and `.kiro/steering/security.md`.

## R1 Index page
- R1.1 `GET /` shows a short header explaining what Necromancer does and a note
  that the site never runs repositories.
- R1.2 One card per report in `site/reports/*.md` showing: repo name, a coloured
  verdict badge (`resurrected`, `healthy`, `partial`, `still-dead`) and a one-line
  summary (dependency issues, tests, upgrades tried) parsed from the Markdown.
- R1.3 Cards are sorted: resurrected, healthy, partial, still-dead; ties by repo name.
- R1.4 Files that are not resurrection reports (no `# Resurrection Report:` title,
  e.g. `README.md`) are not listed. A report whose verdict cannot be parsed is
  shown with a neutral "unknown" badge, never guessed.
- R1.5 Only names matching `REPORT_NAME_RE` are listed or linked.

## R2 Report page
- R2.1 `GET /reports/<name>` renders the Markdown to HTML with a small renderer
  supporting headings, tables, ordered/unordered lists, fenced code, inline code,
  bold, italic, links, blockquotes and rules.
- R2.2 All input is HTML-escaped before any markup is added. Raw HTML in the
  Markdown is never emitted.
- R2.3 Only `http:` and `https:` links become anchors. Any other scheme
  (`javascript:`, `data:`, relative, etc.) is rendered as plain text.
- R2.4 Page has a top summary card (repo, verdict badge, parsed facts) and a back link.

## R3 Design and headers
- R3.1 Dark, clean, responsive, accessible contrast (text/badges at least WCAG AA);
  verdict is conveyed by label text, not colour alone.
- R3.2 Inline CSS only. No external fonts, scripts, images or CDNs.
- R3.3 Keep CSP `default-src 'none'; style-src 'unsafe-inline'`, `nosniff`,
  `no-referrer`, GET-only, `/health`, and the `REPORT_NAME_RE` allowlist with the
  resolve and basename containment checks. Path traversal still returns 400.

## R4 Tests (vitest)
- R4.1 Parser: verdict, repo, dependency issues, test status, upgrades tried, missing fields.
- R4.2 Renderer: each block type; `<script>` and `javascript:` links neutralised.
- R4.3 Index ordering (pure sort and via the live server).
- R4.4 Path traversal still returns 400; existing server tests keep passing.

## Scope
Only files under `src/` (server, `src/viewer/`, tests) and `.kiro/specs/viewer`.
`src/sandbox`, `src/rite`, `src/autopsy` are not touched.
