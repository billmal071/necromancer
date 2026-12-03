/**
 * In-memory FsPort for tests. Excluded from the build (see tsconfig.build.json).
 * Paths are absolute POSIX paths. Symlinks are explicit entries.
 */
import type { FsPort } from './types.js';

export interface MemFs extends FsPort {
  files: Map<string, Buffer>;
  symlinks: Map<string, string>;
  /** Directories whose real path differs from their lexical one: dir -> target dir. */
  dirLinks: Map<string, string>;
  /** Paths that make writeFile throw. */
  failWrites: Set<string>;
  writes: string[];
  set(path: string, content: string | Buffer): void;
  text(path: string): string | undefined;
}

export function makeMemFs(initial: Record<string, string> = {}): MemFs {
  const files = new Map<string, Buffer>();
  const symlinks = new Map<string, string>();
  const dirLinks = new Map<string, string>();
  const failWrites = new Set<string>();
  const writes: string[] = [];
  for (const [k, v] of Object.entries(initial)) files.set(k, Buffer.from(v));

  const mapDir = (path: string): string => {
    for (const [dir, target] of dirLinks) {
      if (path === dir || path.startsWith(dir + '/')) return target + path.slice(dir.length);
    }
    return path;
  };

  return {
    files,
    symlinks,
    dirLinks,
    failWrites,
    writes,
    set(path, content) {
      files.set(path, Buffer.isBuffer(content) ? content : Buffer.from(content));
    },
    text(path) {
      return files.get(path)?.toString('utf8');
    },
    async readFile(path) {
      const b = files.get(mapDir(path));
      if (b === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return Buffer.from(b);
    },
    async writeFile(path, data) {
      if (failWrites.has(path)) throw new Error('EIO');
      writes.push(path);
      files.set(mapDir(path), Buffer.from(data));
    },
    async lstat(path) {
      if (symlinks.has(path)) return { isFile: false, isSymlink: true };
      if (files.has(mapDir(path))) return { isFile: true, isSymlink: false };
      return null;
    },
    async realpath(path) {
      const t = symlinks.get(path);
      if (t !== undefined) return t;
      const m = mapDir(path);
      return files.has(m) || path.split('/').length > 0 ? m : null;
    },
  };
}
