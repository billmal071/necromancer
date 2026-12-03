import type { AutopsyReport, DependencyIssue } from '../autopsy/types.js';
import type { RiteBudget, UpgradeStep } from './types.js';
import { planTiers } from './tiers.js';

export const DEFAULT_BUDGET: RiteBudget = {
  maxSteps: 10,
  stepTimeoutMs: 300_000,
};

/** Map advisory severity to a sort priority (lower = higher priority). */
function severityPriority(severity: string | undefined): number {
  switch (severity) {
    case 'critical': return 0;
    case 'high':     return 1;
    case 'moderate': return 2;
    case 'low':      return 3;
    default:         return 4;
  }
}

/** Approximate semver distance — major diff dominates. */
function semverDistance(pinned: string, latest: string): number {
  const parse = (v: string): [number, number, number] => {
    const parts = v.replace(/^[^0-9]*/, '').split('.').map(Number);
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  };
  const [pm, pn, pp] = parse(pinned);
  const [lm, ln, lp] = parse(latest);
  return (lm - pm) * 1_000_000 + (ln - pn) * 1_000 + (lp - pp);
}

function issueToStep(issue: DependencyIssue): UpgradeStep {
  let reason: UpgradeStep['reason'] = 'outdated';
  let advisorySeverity: UpgradeStep['advisorySeverity'];

  if (issue.advisory) {
    reason = 'advisory';
    const sev = issue.advisory.severity;
    if (sev === 'critical' || sev === 'high' || sev === 'moderate' || sev === 'low') {
      advisorySeverity = sev;
    }
  } else if (issue.deprecated) {
    reason = 'deprecated';
  }

  const step: UpgradeStep = {
    package: issue.name,
    fromVersion: issue.pinned,
    toVersion: issue.latest,
    reason,
    tiers: planTiers(issue.pinned, issue.latest),
  };
  if (advisorySeverity !== undefined) {
    step.advisorySeverity = advisorySeverity;
  }
  return step;
}

/**
 * Pure function: derive an ordered upgrade plan from an autopsy report.
 *
 * Guarantees:
 *  - No step touches a package in `lockedPackages`.
 *  - The returned array length never exceeds `budget.maxSteps`.
 *  - Replacement steps (if any) come first, before any version bump.
 *  - A version bump of a package that a replacement removes is dropped.
 *  - No side effects.
 */
export function planUpgrades(
  report: AutopsyReport,
  lockedPackages: Set<string>,
  budget: RiteBudget,
  replacements: readonly UpgradeStep[] = [],
): UpgradeStep[] {
  // Nothing to do when already green
  if (report.status === 'green') return [];
  // Can't help unsupported stacks
  if (report.status === 'unsupported') return [];

  const replaceSteps = replacements.filter(
    (s) =>
      s.kind === 'replace' &&
      s.replacement !== undefined &&
      !lockedPackages.has(s.package) &&
      !lockedPackages.has(s.replacement.newPackage),
  );
  const replacedNames = new Set(replaceSteps.map((s) => s.package));

  // Filter: skip locked, skip issues with no actionable upgrade
  const actionable = report.dependencyIssues.filter((issue) => {
    if (lockedPackages.has(issue.name)) return false;
    if (replacedNames.has(issue.name)) return false;
    // Only act when there is a concrete newer version to target
    if (issue.latest === 'unknown' || issue.latest === issue.pinned) {
      // Still actionable if there's an advisory (may need a patch)
      return issue.advisory != null;
    }
    return true;
  }).filter((issue) => planTiers(issue.pinned, issue.latest).length > 0);

  // Sort: advisory severity first, then by semver distance descending
  const sorted = [...actionable].sort((a, b) => {
    const aPriority = severityPriority(a.advisory?.severity);
    const bPriority = severityPriority(b.advisory?.severity);
    if (aPriority !== bPriority) return aPriority - bPriority;
    // Higher semver distance first
    return semverDistance(b.pinned, b.latest) - semverDistance(a.pinned, a.latest);
  });

  // Replacements first, then version bumps; one cap over both.
  return [...replaceSteps, ...sorted.map(issueToStep)].slice(0, budget.maxSteps);
}
