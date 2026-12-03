import { describe, it, expect, vi } from 'vitest';
import * as fc from 'fast-check';
import { buildDockerArgv, validateUpgradeArgs } from './runner.ts';
import { makeSandboxExecutor } from './executor.ts';

const INSTALL = ['npm', 'install', 'uglify-js@^2.x', '--save-dev', '--ignore-scripts'];
const UNINSTALL = ['npm', 'uninstall', 'uglifyjs', '--ignore-scripts'];

function argvFor(upgradeArgs: string[]) {
  return buildDockerArgv({ repoPath: '/tmp/necromancer-x', image: 'node:22-slim', phase: 'upgrade', upgradeArgs });
}

describe('validateUpgradeArgs', () => {
  it('accepts the two replace forms', () => {
    expect(validateUpgradeArgs(INSTALL)).toBeUndefined();
    expect(validateUpgradeArgs(['npm', 'install', 'uglify-js@2.8.29', '--save', '--ignore-scripts'])).toBeUndefined();
    expect(validateUpgradeArgs(['npm', 'install', '@s/n@~0.3.x', '--save-dev', '--ignore-scripts'])).toBeUndefined();
    expect(validateUpgradeArgs(UNINSTALL)).toBeUndefined();
    expect(validateUpgradeArgs(['npm', 'uninstall', '@s/n', '--ignore-scripts'])).toBeUndefined();
  });

  it('still accepts the existing upgrade form with --legacy-peer-deps', () => {
    expect(validateUpgradeArgs(['npm', 'install', 'lodash@4.17.21', '--save', '--legacy-peer-deps', '--ignore-scripts'])).toBeUndefined();
  });

  it.each([
    [['npm', 'install', 'a@1.0.0', '--save-dev', '--ignore-scripts', '--foreground-scripts']],
    [['npm', 'install', 'a@1.0.0', '--save-dev', '--ignore-scripts', '--registry=http://evil']],
    [['npm', 'install', 'a@1.0.0', '--save-dev', '--save', '--ignore-scripts']],
    [['npm', 'install', 'a@1.0.0', '--ignore-scripts']],
    [['npm', 'install', '--ignore-scripts', 'a@1.0.0', '--save']],
    [['npm', 'install', 'a;rm@1.0.0', '--save', '--ignore-scripts']],
    [['npm', 'install', '$(x)@1.0.0', '--save', '--ignore-scripts']],
    [['npm', 'install', 'a@latest', '--save', '--ignore-scripts']],
    [['npm', 'install', 'a@1.0.0 && x', '--save', '--ignore-scripts']],
    [['npm', 'install', 'a', '--save', '--ignore-scripts']],
    [['npm', 'install', '-g@1.0.0', '--save', '--ignore-scripts']],
    [['npm', 'uninstall', 'a', '--ignore-scripts', '--force']],
    [['npm', 'uninstall', 'a']],
    [['npm', 'uninstall', 'a b', '--ignore-scripts']],
    [['npm', 'uninstall', 'a;b', '--ignore-scripts']],
    [['npm', 'uninstall', '--ignore-scripts']],
    [['npm', 'run', 'x', '--ignore-scripts']],
    [['npm', 'exec', 'x', '--ignore-scripts']],
    [['pnpm', 'add', 'a@1.0.0', '--save', '--ignore-scripts']],
    [['yarn', 'add', 'a@1.0.0', '--save', '--ignore-scripts']],
    [['yarn', 'remove', 'a', '--ignore-scripts']],
    [['sh', '-c', 'x', '--ignore-scripts']],
  ])('refuses %j', (args) => {
    expect(validateUpgradeArgs(args)).toBeDefined();
    expect(() => argvFor(args)).toThrow();
  });

  it('property: any package name with a character outside the charset is refused in both forms', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }).filter((s) => !/^[a-z0-9._-]+$/.test(s)), (name) => {
        expect(validateUpgradeArgs(['npm', 'uninstall', name, '--ignore-scripts'])).toBeDefined();
        expect(validateUpgradeArgs(['npm', 'install', `${name}@1.0.0`, '--save', '--ignore-scripts'])).toBeDefined();
      }),
      { numRuns: 500 },
    );
  });
});

describe('buildDockerArgv for replace commands', () => {
  it.each([[INSTALL], [UNINSTALL]])('keeps every Docker flag for %j', (args) => {
    const argv = argvFor(args);
    for (const f of [
      '--network=bridge', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '--user=1001:1001', '--pids-limit=256', '--volume=/tmp/necromancer-x:/work:rw',
      '--tmpfs=/tmp:rw,noexec,nosuid,size=256m',
      '--env=npm_config_userconfig=/nonexistent/user.npmrc',
      '--env=npm_config_globalconfig=/nonexistent/global.npmrc',
    ]) expect(argv).toContain(f);
    expect(argv).not.toContain('--privileged');
    expect(argv.slice(-args.length)).toEqual(args);
  });
});

describe('sandbox executor with replace commands', () => {
  const runner = () => vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 1, timedOut: false }));

  it('runs both forms in the upgrade phase (bridge network)', async () => {
    const r = runner();
    const ex = makeSandboxExecutor('node:22-slim', r);
    await ex('npm', INSTALL.slice(1), '/tmp/necromancer-x', 1000);
    await ex('npm', UNINSTALL.slice(1), '/tmp/necromancer-x', 1000);
    expect(r).toHaveBeenCalledTimes(2);
    for (const call of r.mock.calls) expect((call as unknown as [string[]])[0]).toContain('--network=bridge');
  });

  it.each([
    ['npm', ['uninstall', 'a', '--ignore-scripts', '--force']],
    ['npm', ['uninstall', 'a;b', '--ignore-scripts']],
    ['npm', ['uninstall', 'a']],
    ['npm', ['install', 'a;b@1.0.0', '--save-dev', '--ignore-scripts']],
    ['pnpm', ['add', 'a']],
    ['pnpm', ['remove', 'a']],
    ['yarn', ['add', 'a']],
    ['yarn', ['remove', 'a']],
  ])('refuses %s %j without starting a container', async (cmd, args) => {
    const r = runner();
    const res = await makeSandboxExecutor('node:22-slim', r)(cmd, args, '/tmp/necromancer-x', 1000);
    expect(res.exitCode).not.toBe(0);
    expect(r).not.toHaveBeenCalled();
  });
});
