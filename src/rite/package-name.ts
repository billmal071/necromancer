/**
 * Strict npm package-name check shared by the runner (validateUpgradeInput), the replacement
 * parser and the sandbox argv validator.
 *
 * Lowercase, no spaces, scoped names (@scope/name) allowed. Rejects anything starting with '-'
 * (would be read as a flag) and any shell metacharacter, URL syntax or path traversal.
 */
export const VALID_PACKAGE_NAME =
  /^(?:@[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?\/)?[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

/** npm's own limit on a package name. */
export const MAX_PACKAGE_NAME_LENGTH = 214;

/** True when `name` is a string that passes VALID_PACKAGE_NAME and the length cap. */
export function isValidPackageName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= MAX_PACKAGE_NAME_LENGTH &&
    VALID_PACKAGE_NAME.test(name)
  );
}
