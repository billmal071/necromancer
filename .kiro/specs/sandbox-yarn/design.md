# Sandbox yarn classic support: design

## Routing (`src/sandbox/executor.ts`)
`SUPPORTED_COMMANDS` stays `npm`, `tsc`. A separate check allows
`cmd === 'yarn' && args[0] === 'install'`. Anything else is refused before a
container is started, with the existing message (still containing "only supports npm").
For an accepted yarn call, the executor calls `buildDockerArgv` with
`phase: 'install'` and `packageManager: 'yarn'`. The args that `runInstall` sends
(`--frozen-lockfile`) are not forwarded: the script in the container is fixed and
tries the variants itself.

## Runner (`src/sandbox/runner.ts`)
`SandboxRunOptions` gets `packageManager?: 'npm' | 'yarn'` (default `'npm'`).
It only changes the command of the `install` phase. Every flag that
`buildDockerArgv` emits is computed independently of it, so none can differ.
The yarn install command is the exported constant `YARN_INSTALL_SCRIPT`, passed as
`['sh', '-c', YARN_INSTALL_SCRIPT]`. No parameter is interpolated.

### Script steps (joined with `&&`)
1. `npm install --prefix /tmp/y --ignore-scripts --no-audit --no-fund yarn@1.22.22`
2. `( node /tmp/y/node_modules/yarn/bin/yarn.js install --ignore-scripts --frozen-lockfile || ... install --ignore-scripts || ... install --ignore-scripts --ignore-engines )`
3. Persist yarn for later containers (after the install, so yarn cannot prune it):
   `mkdir -p node_modules/.bin`, `rm -rf node_modules/.yarn-cli`,
   `cp -R /tmp/y/node_modules/yarn node_modules/.yarn-cli`, `rm -f node_modules/.bin/yarn`,
   write the launcher with `printf`, `chmod 755`.

Launcher content:
```
#!/usr/bin/env node
require("/work/node_modules/.yarn-cli/bin/yarn.js");
```
`rm -f` before writing matters: if the repo depends on the `yarn` package,
`node_modules/.bin/yarn` is a symlink and `>` would overwrite the package file.

### Why this launcher design
- `/tmp` is `noexec` and empty in later containers, so yarn has to live in `/work`.
- The bind mount at `/work` is not `noexec`, and `npm run` puts `node_modules/.bin`
  on `PATH`, so repo scripts that call `yarn` resolve to the launcher with no
  change to the build/test argv or flags.
- A cleaner alternative (adding `PATH` or a second mount) would change the build/test
  argv. Not done: it would touch the flags this feature must not touch.
- Cost: `node_modules/.yarn-cli` and `.bin/yarn` appear in the sandbox copy. They are
  inside `node_modules`, which is normally git-ignored, so `patch.diff` is unaffected.

## Autopsy wiring (`src/autopsy/install.ts`)
`pmInstallCommand('yarn')` already returns `['yarn', ['install', '--frozen-lockfile']]`
and `runInstall` passes the detected manager through, so no code change is needed
there. The host path runs yarn directly as before. A test pins that contract.

## Not changed
`applyUpgrade` (`npm install pkg@spec --ignore-scripts`), build, test, pnpm refusal,
Docker flags.

## Known limits
- npm/yarn read project-level `.npmrc` / `.yarnrc`. A `.yarnrc` `yarn-path` makes
  yarn run a repo-chosen script during install. It runs inside the container
  (capabilities dropped, non-root, read-only root), not on the host.
- Yarn 1.22.22 is fetched from the registry at install time and not integrity-pinned
  beyond the version.
- Not run against real Docker or real yarn repos at the time of writing.
