/**
 * Discovery of 'replace' steps. This is the I/O edge around the pure helpers in replacement.ts.
 *
 * Security: the only external calls are read-only `npm view <validated name> <field>` metadata
 * lookups on the host, run in the OS temp directory (not in the repo, so a repo .npmrc is not
 * read), with a 30 s timeout. No repo code is executed. Nothing here throws.
 */
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { resolveExitCode } from '../autopsy/exit-code.js';
import type { AutopsyReport, Executor, StepResult } from '../autopsy/types.js';
import { isValidPackageName } from './package-name.js';
import { culpritPackages, parseReplacement } from './replacement.js';
import { VALID_SEMVER, planTiers } from './tiers.js';
import type { DependencySection, UpgradeStep } from './types.js';

export const METADATA_TIMEOUT_MS = 30_000;
const MAX_MESSAGE_LENGTH = 1000;

/** Two different nonexistent files: npm refuses a config where both point at one path. */
const NPMRC_ENV = {
  npm_config_userconfig: '/nonexistent/user.npmrc',
  npm_config_globalconfig: '/nonexistent/global.npmrc',
};

/** Default metadata executor: plain host execa. Never throws; a missing exit code is a failure. */
export const hostMetadataExecutor: Executor = async (cmd, args, cwd, timeout) => {
  const start = Date.now();
  const command = [cmd, ...args].join(' ');
  try {
    const r = await execa(cmd, args, { cwd, timeout, reject: false, env: NPMRC_ENV });
    return {
      command,
      exitCode: resolveExitCode(r),
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
      durationMs: Date.now() - start,
    };
  } catch (err: unknown) {
    return { command, exitCode: 1, stdout: '', stderr: String(err), durationMs: Date.now() - start };
  }
};

/** Run `npm view <name> <field>`; returns trimmed stdout, or undefined on any failure. */
async function npmView(
  executor: Executor,
  name: string,
  field: 'deprecated' | 'version',
): Promise<string | undefined> {
  if (!isValidPackageName(name)) return undefined;
  try {
    const r: StepResult = await executor('npm', ['view', name, field], tmpdir(), METADATA_TIMEOUT_MS);
    if (r.exitCode !== 0) return undefined;
    const out = String(r.stdout ?? '').trim();
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

interface DepMaps {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string') out[k] = val;
  }
  return out;
}

async function readDeps(sandboxPath: string): Promise<DepMaps | undefined> {
  try {
    const raw = await readFile(join(sandboxPath, 'package.json'), 'utf-8');
    if (typeof raw !== 'string') return undefined;
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    return { dependencies: stringMap(pkg.dependencies), devDependencies: stringMap(pkg.devDependencies) };
  } catch {
    return undefined;
  }
}

/**
 * Build 'replace' steps for deprecated direct dependencies named in the baseline failure.
 * Returns [] when nothing applies. Never throws.
 */
export async function findReplacementSteps(
  report: AutopsyReport,
  lockedPackages: ReadonlySet<string>,
  executor: Executor = hostMetadataExecutor,
): Promise<UpgradeStep[]> {
  try {
    if (report.status === 'green' || report.status === 'unsupported') return [];
    const failing = [report.build, report.test].find((r) => r !== undefined && r.exitCode !== 0);
    if (failing === undefined) return [];
    const output = `${failing.stderr}\n${failing.stdout}`;
    if (!output.includes('node_modules/')) return [];

    const deps = await readDeps(report.sandboxPath);
    if (deps === undefined) return [];
    const direct = new Set([...Object.keys(deps.dependencies), ...Object.keys(deps.devDependencies)]);

    const steps: UpgradeStep[] = [];
    const used = new Set<string>();
    for (const name of culpritPackages(output, direct)) {
      if (lockedPackages.has(name)) continue;
      const message = await npmView(executor, name, 'deprecated');
      if (message === undefined) continue;
      const replacement = parseReplacement(message, name);
      if (replacement === undefined || lockedPackages.has(replacement) || used.has(replacement)) continue;

      const section: DependencySection = Object.prototype.hasOwnProperty.call(deps.dependencies, name) ? 'dependencies' : 'devDependencies';
      const pinned = deps[section][name];
      if (pinned === undefined) continue;

      const rawLatest = await npmView(executor, replacement, 'version');
      const latest = rawLatest !== undefined && VALID_SEMVER.test(rawLatest) ? rawLatest : 'unknown';
      const tiers = planTiers(pinned, latest);
      if (tiers.length === 0) continue;

      used.add(replacement);
      steps.push({
        kind: 'replace',
        package: name,
        fromVersion: pinned,
        toVersion: latest,
        reason: 'deprecated',
        tiers,
        replacement: {
          oldPackage: name,
          newPackage: replacement,
          section,
          deprecationMessage: message.slice(0, MAX_MESSAGE_LENGTH),
        },
      });
    }
    return steps;
  } catch {
    return [];
  }
}
