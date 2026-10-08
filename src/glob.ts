// Glob matching for an ADR's `paths` (gitignore-flavoured) and `repos` (fnmatch).

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\/-]/;

function escapeChar(c: string): string {
  return REGEX_SPECIAL.test(c) ? "\\" + c : c;
}

/**
 * A bracket expression starting at pat[i] as a RegExp class, or null when there is no
 * closing ']' or the class is not a valid regex (e.g. a reversed range like [z-a]).
 * Callers then treat '[' literally, so a bad pattern can never crash a lookup.
 */
function charClass(pat: string, i: number): { src: string; end: number } | null {
  const j = pat.indexOf("]", i + 1);
  if (j === -1) return null;
  let body = pat.slice(i + 1, j);
  if (body.startsWith("!")) body = "^" + body.slice(1);
  const src = "[" + body.split("\\").join("\\\\") + "]";
  try {
    new RegExp(src);
  } catch {
    return null;
  }
  return { src, end: j };
}

/** A human-readable problem with a glob pattern, or null if it is fine. */
export function globProblem(pattern: string): string | null {
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== "[") continue;
    const j = pattern.indexOf("]", i + 1);
    if (j === -1) return `'${pattern}' has an unclosed '['`;
    if (!charClass(pattern, i)) return `'${pattern}' has an invalid character class '${pattern.slice(i, j + 1)}'`;
    i = j;
  }
  return null;
}

export function globRegex(pat: string): string {
  let src = "";
  let i = 0;
  while (i < pat.length) {
    const c = pat[i]!;
    if (c === "*") {
      if (pat.startsWith("**/", i)) {
        src += "(?:.*/)?";
        i += 3;
        continue;
      }
      if (pat.startsWith("**", i)) {
        src += ".*";
        i += 2;
        continue;
      }
      src += "[^/]*";
    } else if (c === "?") {
      src += "[^/]";
    } else if (c === "[") {
      const cls = charClass(pat, i);
      if (cls) {
        src += cls.src;
        i = cls.end;
      } else {
        src += escapeChar(c);
      }
    } else {
      src += escapeChar(c);
    }
    i++;
  }
  return src;
}

const globCache = new Map<string, RegExp>();

/**
 * gitignore-flavoured globbing:
 * - '**' spans directories;
 * - a pattern without '/' matches a file name anywhere, unless it is anchored with a
 *   leading '/' (or './'), which means "at the repository root";
 * - a directory pattern ('src/db', 'src/db/' or 'src/db/**') matches everything inside it.
 */
export function pathMatches(pattern: string, filePath: string): boolean {
  let rx = globCache.get(pattern);
  if (!rx) {
    let pat = pattern.trim().split("\\").join("/");
    let anchored = false;
    if (pat.startsWith("./")) {
      pat = pat.slice(2);
      anchored = true;
    }
    if (pat.startsWith("/")) {
      pat = pat.replace(/^\/+/, "");
      anchored = true;
    }
    pat = pat.replace(/\/+$/, "");
    while (pat.endsWith("/**")) pat = pat.slice(0, -3); // contents are matched below anyway
    if (!anchored && !pat.includes("/")) pat = "**/" + pat;
    rx = new RegExp("^" + globRegex(pat) + "(?:/.*)?$");
    globCache.set(pattern, rx);
  }
  let p = filePath.split("\\").join("/");
  while (p.startsWith("./")) p = p.slice(2);
  return rx.test(p.replace(/^\/+/, ""));
}

/** Python fnmatch.fnmatchcase semantics ('*' also crosses '/'), compared case-insensitively. */
export function repoMatches(pattern: string, project: string): boolean {
  const pat = pattern.trim().toLowerCase();
  let src = "";
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i]!;
    if (c === "*") src += ".*";
    else if (c === "?") src += ".";
    else if (c === "[") {
      const cls = charClass(pat, i);
      if (cls) {
        src += cls.src;
        i = cls.end;
      } else {
        src += escapeChar(c);
      }
    } else src += escapeChar(c);
  }
  return new RegExp("^" + src + "$", "s").test(project.toLowerCase());
}
