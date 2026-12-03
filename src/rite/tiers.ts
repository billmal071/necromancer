import type { StepResult } from '../autopsy/types.js';
import type { UpgradeTier } from './types.js';

/**
 * Strict exact version: major.minor.patch with optional pre-release and build
 * metadata. Rejects whitespace and shell metacharacters.
 */
export const VALID_SEMVER =
  /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9._-]+)?(?:\+[a-zA-Z0-9._-]+)?$/;

/**
 * Strict tier-1 range. Only two shapes pass:
 *   ^N.x      (N >= 1)
 *   ~0.M.x
 * Numbers are bounded to 9 digits.
 */
export const VALID_RANGE = /^(?:\^[1-9][0-9]{0,8}\.x|~0\.[0-9]{1,9}\.x)$/;

/** True when the spec is a strict exact version or a strict tier-1 range. */
export function isValidSpec(spec: string): boolean {
  return VALID_SEMVER.test(spec) || VALID_RANGE.test(spec);
}

const PINNED_PREFIX = /^[\^~>=<v\s]*([0-9]{1,9})\.([0-9]{1,9})(?:[.\-+ ]|$)/;

function parseMajorMinor(version: string): [number, number] | undefined {
  const m = PINNED_PREFIX.exec(version);
  if (m === null) return undefined;
  return [Number(m[1]), Number(m[2])];
}

/**
 * Tier-1 range computed from the pinned version string only.
 * `^N.x` for N >= 1, `~0.M.x` for major 0, undefined when unparsable.
 */
export function tier1Range(pinned: string): string | undefined {
  const mm = parseMajorMinor(pinned);
  if (mm === undefined) return undefined;
  const [major, minor] = mm;
  const range = major === 0 ? `~0.${minor}.x` : `^${major}.x`;
  return VALID_RANGE.test(range) ? range : undefined;
}

/** True when `latest` lies inside the tier-1 range (same major, or same 0.minor). */
export function latestInRange(range: string, latest: string): boolean {
  const mm = parseMajorMinor(latest);
  if (mm === undefined) return false;
  const [major, minor] = mm;
  if (range.startsWith('^')) return major === Number(range.slice(1).split('.')[0]);
  if (range.startsWith('~0.')) return major === 0 && minor === Number(range.split('.')[1]);
  return false;
}

/**
 * Ordered attempts for one package. Tier 1 first (if any), then tier 2 (if any).
 * Pure: depends only on the two version strings.
 */
export function planTiers(pinned: string, latest: string): UpgradeTier[] {
  const tiers: UpgradeTier[] = [];
  const range = tier1Range(pinned);
  if (range !== undefined) {
    tiers.push({ tier: 1, spec: range, kind: 'range' });
  }
  const latestUsable = VALID_SEMVER.test(latest);
  if (latestUsable && (range === undefined || !latestInRange(range, latest))) {
    tiers.push({ tier: 2, spec: latest, kind: 'exact' });
  }
  return tiers;
}

// ── Phase comparison ────────────────────────────────────────────────────────

export interface PhaseResults {
  install: Pick<StepResult, 'exitCode'>;
  build: Pick<StepResult, 'exitCode'>;
  test?: Pick<StepResult, 'exitCode'> | undefined;
}

type PhaseName = 'install' | 'build' | 'test';
const PHASES: PhaseName[] = ['install', 'build', 'test'];

function isGreen(p: Pick<StepResult, 'exitCode'> | undefined): boolean {
  return p !== undefined && p.exitCode === 0;
}

/** Number of phases with exit code 0. A missing test phase counts as not green. */
export function greenPhases(r: PhaseResults): number {
  return PHASES.filter((n) => isGreen(r[n])).length;
}

/** Install and build exit 0 and the test exit code is 0 (or there is no test phase). */
export function isFullyGreen(r: PhaseResults): boolean {
  return isGreen(r.install) && isGreen(r.build) && (r.test === undefined || r.test.exitCode === 0);
}

/** A phase that was green before is now present and not green. */
export function hasRegression(before: PhaseResults, after: PhaseResults): boolean {
  return PHASES.some((n) => isGreen(before[n]) && after[n] !== undefined && after[n]!.exitCode !== 0);
}

export type Classification = 'improved' | 'regressed' | 'no-change';

/**
 * Deterministic verdict for one attempt.
 *  1. fully green                      -> improved
 *  2. any green phase turned red       -> regressed
 *  3. green phase count strictly rose  -> improved
 *  4. otherwise                        -> no-change
 */
export function classify(before: PhaseResults, after: PhaseResults): Classification {
  if (isFullyGreen(after)) return 'improved';
  if (hasRegression(before, after)) return 'regressed';
  if (greenPhases(after) > greenPhases(before)) return 'improved';
  return 'no-change';
}
