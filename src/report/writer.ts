import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AutopsyReport } from '../autopsy/types.js';
import type { RiteResult } from '../rite/types.js';
import type { AiRepairResult } from '../ai/types.js';
import { buildReport, buildPrBody, deriveVerdict, hasKeptAiEdits } from './render.js';
import { collectPatch } from './patch.js';
import type { ReportResult } from './types.js';

/**
 * Write all report artefacts to outDir:
 *   report.md   — human-readable resurrection report
 *   patch.diff  — git diff of the sandbox (without the AI-edited files)
 *   pr-body.md  — PR description ready to paste
 *   ai.patch    — only when AI edits were kept: unified diff of those edits
 *
 * Returns a ReportResult with absolute paths to each file and the verdict.
 */
export async function writeReport(
  autopsy: AutopsyReport,
  rite: RiteResult,
  outDir: string,
  ai?: AiRepairResult,
): Promise<ReportResult> {
  // Ensure the output directory exists
  await mkdir(outDir, { recursive: true });

  const reportPath = join(outDir, 'report.md');
  const patchPath  = join(outDir, 'patch.diff');
  const prBodyPath = join(outDir, 'pr-body.md');
  const aiPatchPath = join(outDir, 'ai.patch');

  // Relative path from outDir to report.md (for the PR body link)
  const reportRelPath = 'report.md';

  const verdict = deriveVerdict(rite, ai);

  // Build content (pure, no I/O)
  const reportContent = buildReport(autopsy, rite, ai);
  const prBodyContent = buildPrBody(autopsy, rite, reportRelPath, ai);

  // Collect patch (may be empty). AI-edited files are excluded: they live in ai.patch.
  const patchContent = await collectPatch(rite.sandboxPath, ai?.editedFiles ?? []);
  const patchLines   = patchContent ? patchContent.split('\n').length : 0;

  const writeAiPatch = ai !== undefined && ai.keptPatch !== '';

  // Write files
  await Promise.all([
    writeFile(reportPath,  reportContent,  'utf-8'),
    writeFile(patchPath,   patchContent,   'utf-8'),
    writeFile(prBodyPath,  prBodyContent,  'utf-8'),
    ...(writeAiPatch ? [writeFile(aiPatchPath, ai?.keptPatch ?? '', 'utf-8')] : []),
  ]);

  return {
    reportPath,
    patchPath,
    prBodyPath,
    verdict,
    patchLines,
    ...(writeAiPatch ? { aiPatchPath } : {}),
    ...(ai !== undefined ? { aiAssisted: hasKeptAiEdits(ai) } : {}),
  };
}
