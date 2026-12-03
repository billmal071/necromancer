/**
 * Minimal matcher for the repo-root .gitignore. Pure.
 *
 * Supported: comments, blank lines, `dir/`, `/anchored`, `*`, `**`, `?`. Negations (`!x`)
 * are skipped, which can only make MORE paths ignored. Nested .gitignore files, global
 * excludes and `[...]` classes are not supported (the bracket is matched literally).
 * node_modules and .git are always ignored.
 */

function globToRegexSource(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i++;
        if (glob[i + 1] === '/') i++; // `**/` also matches zero directories
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return out;
}

interface Rule {
  re: RegExp;
  anchored: boolean;
  dirOnly: boolean;
}

function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/\s+$/, '');
    if (line === '' || line.startsWith('#') || line.startsWith('!')) continue;
    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    let anchored = false;
    if (line.startsWith('/')) {
      anchored = true;
      line = line.slice(1);
    } else if (line.includes('/')) {
      anchored = true;
    }
    if (line === '') continue;
    rules.push({ re: new RegExp(`^${globToRegexSource(line)}$`), anchored, dirOnly });
  }
  return rules;
}

/** Build a predicate over repo-relative POSIX paths (files). */
export function makeIgnoreMatcher(gitignoreText: string): (relPath: string) => boolean {
  const rules = parseRules(gitignoreText);
  return (relPath: string): boolean => {
    const segments = relPath.split('/');
    if (segments.some((s) => s === 'node_modules' || s === '.git')) return true;
    for (const rule of rules) {
      if (rule.anchored) {
        for (let k = 1; k <= segments.length; k++) {
          const isLast = k === segments.length;
          if (rule.dirOnly && isLast) continue; // the path is a file, not a directory
          if (rule.re.test(segments.slice(0, k).join('/'))) return true;
        }
      } else {
        for (let k = 0; k < segments.length; k++) {
          const isLast = k === segments.length - 1;
          if (rule.dirOnly && isLast) continue;
          if (rule.re.test(segments[k]!)) return true;
        }
      }
    }
    return false;
  };
}
