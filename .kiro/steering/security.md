# Necromancer: security rules

Necromancer runs code from repositories it does not trust. These rules apply to
every change, alongside `product.md`.

- Never run target-repo code on the host when `--sandbox` is set. That covers install,
  build, test and upgrade, and any new step that executes repo-controlled code or
  scripts. If a step cannot run in the sandbox, skip it and say so in the report.
- Never weaken a Docker flag without a test. Removing or loosening `--cap-drop=ALL`,
  `no-new-privileges`, `--read-only`, the non-root user, resource limits, or the
  `--network=none` rule for build and test requires a test that states why and
  covers the new behaviour. Never add `--privileged`, host networking, or a bind mount
  other than the repo at `/work`.
- Fail closed. With `--sandbox` and no Docker, stop with exit code 1. Never fall back
  to the host.
- A missing exit code is a failure. A timeout or a signal kill is a failure (timeout
  is 124), never 0. Do not write `exitCode ?? 0`.
- Validate every value that reaches a command line. Package names, versions, image
  names, paths and URLs are checked against a strict pattern before use. No string
  interpolation of repo-controlled values into shell scripts. Always pass
  `--ignore-scripts` to npm when installing from or upgrading a target repo.
- Keep `--sandbox` off by default unless the user decides otherwise. Do not enable it
  or disable it implicitly.
- State known limits in the docs. A project-level `.npmrc` is still read by npm; do not
  claim npm config is fully isolated.
- Test on a real repository before claiming a fix. Unit tests with fakes are not enough
  for a security or sandbox change; run the CLI against a real public repo and keep the
  output.
