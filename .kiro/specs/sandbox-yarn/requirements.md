# Sandbox yarn classic support: requirements

## Problem
Running the sandbox on 40 real abandoned repos showed that the 9 repos using yarn
classic (`yarn.lock`) were refused by the sandbox executor ("Sandbox mode only
supports npm repositories") and so could never be revived with `--sandbox`.

## Scope
- Add yarn classic (v1) support to the **sandbox only**. The host path is unchanged.
- pnpm stays refused, with the same clear error. No other package manager is added.

## Requirements

### R-1 Only `yarn install` is accepted
The sandbox executor accepts `cmd === 'yarn'` only when `args[0] === 'install'`, and
routes it to the install phase. Every other yarn invocation (`yarn add`, `yarn run`,
`yarn`, `yarn build`, empty args) is refused with exit code 1 and no container started.

### R-2 pnpm and other commands stay refused
`pnpm`, `bun`, `sh` and any other command are refused exactly as before. The refusal
message still contains "only supports npm" and the quoted command name.

### R-3 Fixed install script
The yarn install phase runs a fixed `sh -c` string. No value from the repo, the CLI
or the caller is interpolated into it. It always passes `--ignore-scripts`.

### R-4 Yarn is obtained safely
Yarn 1.22.22 is installed from the npm registry into `/tmp/y` (install phase has
network) with `--ignore-scripts`, and run as `node /tmp/y/node_modules/yarn/bin/yarn.js`
because `/tmp` is `noexec`.

### R-5 Install fallbacks
Try `--frozen-lockfile`, then without it, then with `--ignore-engines`. The phase
fails (non-zero exit) if all three fail.

### R-6 `yarn` available to build and test phases
Repo scripts run by `npm run build` / `npm test` may call `yarn`. Build and test have
no network and a fresh `/tmp`, so a successful yarn install phase leaves a launcher
`node_modules/.bin/yarn` and a copy of yarn at `node_modules/.yarn-cli` inside the repo.

### R-7 No sandbox flag weakened
Every existing Docker flag is identical for the yarn install phase: `--network=bridge`
(install only), `--read-only`, `/tmp` noexec tmpfs, `--cap-drop=ALL`,
`no-new-privileges`, `--user=1001:1001`, resource limits, only the `/work` bind mount.
Build and test phases are unchanged and stay `--network=none`.

### R-8 Rite upgrade unchanged
Upgrade steps keep using `npm install <pkg>@<spec> --ignore-scripts`.

### R-9 Known limits are documented
A project-level `.npmrc` or `.yarnrc` in the target repo is still read, and a
`.yarnrc` `yarn-path` entry can make yarn run a repo-supplied script inside the
install container. That runs inside the sandbox only.
