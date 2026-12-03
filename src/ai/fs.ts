import { readFile, writeFile, lstat, realpath } from 'node:fs/promises';
import type { FsPort } from './types.js';

/** The real FsPort. Used by the CLI; tests inject an in-memory one. */
export const nodeFs: FsPort = {
  readFile: (path) => readFile(path),
  writeFile: (path, data) => writeFile(path, data),
  async lstat(path) {
    try {
      const s = await lstat(path);
      return { isFile: s.isFile(), isSymlink: s.isSymbolicLink() };
    } catch {
      return null;
    }
  },
  async realpath(path) {
    try {
      return await realpath(path);
    } catch {
      return null;
    }
  },
};
