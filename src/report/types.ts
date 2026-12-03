/** Verdict classification for the resurrection report. */
export type Verdict = 'resurrected' | 'healthy' | 'partial' | 'still-dead';

/** Summary returned by writeReport. */
export interface ReportResult {
  /** Absolute path to report.md */
  reportPath: string;
  /** Absolute path to patch.diff */
  patchPath: string;
  /** Absolute path to pr-body.md */
  prBodyPath: string;
  /** Overall verdict derived from the rite result. */
  verdict: Verdict;
  /** Number of lines in the git diff (0 if empty or failed). */
  patchLines: number;
  /** Absolute path to ai.patch. Present only when AI edits were kept. */
  aiPatchPath?: string;
  /** Present only when --ai was used: true when at least one AI edit was kept. */
  aiAssisted?: boolean;
}
