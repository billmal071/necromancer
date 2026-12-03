import type { StepResult } from '../autopsy/types.js';

/**
 * The ONLY thing the AI stage knows about the model. The model returns text; it never
 * touches the filesystem. Our code validates and applies edits.
 */
export interface ModelPort {
  complete(prompt: string, opts: { timeoutMs: number }): Promise<string>;
}

/** A ModelPort that can say why its last call returned no usable text. */
export interface DiagnosticModelPort extends ModelPort {
  lastError(): string | undefined;
}

/** Minimal filesystem port so tests can inject a fake. All paths are absolute. */
export interface FsPort {
  /** Throws when the file cannot be read. */
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, data: Buffer): Promise<void>;
  /** lstat semantics (does not follow symlinks). null when the path does not exist. */
  lstat(path: string): Promise<{ isFile: boolean; isSymlink: boolean } | null>;
  /** Fully resolved path, or null when it cannot be resolved. */
  realpath(path: string): Promise<string | null>;
}

/** One find/replace edit proposed by the model. */
export interface AiEdit {
  path: string;
  find: string;
  replace: string;
}

export interface PhaseExitCodes {
  install: number;
  build: number;
  test?: number;
}

export type AiAttemptOutcome =
  | 'kept'
  | 'restored'
  | 'rejected'
  | 'model-error'
  | 'timed-out'
  | 'apply-failed';

/** One attempt, as shown in the report. Never contains the raw prompt. */
export interface AiAttemptRecord {
  attempt: number;
  explanation?: string;
  outcome: AiAttemptOutcome;
  /** Rejection reason, model error text, or a short note. */
  detail?: string;
  /** Exact unified diff of the edits that were applied for this attempt ('' if none). */
  diff: string;
  classification?: 'improved' | 'no-change' | 'regressed';
  exitCodes?: PhaseExitCodes;
  /** False when the byte-for-byte restore could not be verified. */
  restoreVerified?: boolean;
}

export interface AiRepairResult {
  status: 'skipped' | 'ran';
  skipReason?: string;
  /** Label of the model used, for the report. */
  model?: string;
  attemptsAllowed: number;
  attempts: AiAttemptRecord[];
  /** Unified diff of every kept edit against the pre-AI files ('' when none kept). */
  keptPatch: string;
  keptCount: number;
  editedFiles: string[];
  baseline?: PhaseExitCodes;
  final?: PhaseExitCodes;
  /** True only when the final install, build and tests all exit 0. */
  green: boolean;
  /** True when a restore could not be verified: the files on disk may not match. */
  uncertain: boolean;
  stoppedBecause?: string;
}

export type { StepResult };
