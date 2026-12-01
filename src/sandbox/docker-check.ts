/**
 * src/sandbox/docker-check.ts
 *
 * Checks whether Docker is available and usable on the current host.
 *
 * The check is intentionally injected via a runner so tests can fake it
 * without spawning real processes.
 */

import { execa } from 'execa';

export type DockerChecker = () => Promise<boolean>;

/**
 * Default checker: runs `docker info` and treats exit 0 as "Docker is up".
 * Any error (not found, daemon not running, permission denied) returns false.
 */
export const defaultDockerChecker: DockerChecker = async (): Promise<boolean> => {
  try {
    const result = await execa('docker', ['info'], {
      timeout: 10_000,
      reject: false,
      all: true,
    });
    return result.exitCode === 0;
  } catch {
    return false;
  }
};

/**
 * Checks whether Docker is available, using the provided checker.
 *
 * @param checker  Injectable checker; defaults to real Docker probe.
 * @returns  true if Docker is available, false otherwise.
 */
export async function checkDockerAvailable(
  checker: DockerChecker = defaultDockerChecker,
): Promise<boolean> {
  return checker();
}
