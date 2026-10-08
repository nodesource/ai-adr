// Front matter: a deliberately small YAML subset (flat keys, scalars, lists), so
// adrctl needs no YAML dependency. `validate` reports anything outside the subset.

import { AdrError } from "./util.ts";

export type FmValue = string | string[] | null;
export type FrontMatter = Record<string, FmValue>;

const KEY_LINE_RE = /^([A-Za-z0-9_.-]+)\s*:(.*)$/;
const KEY_PREFIX_RE = /^([A-Za-z0-9_.-]+)\s*:/;

/**
 * Walk a line the way YAML scalars quote: a quote only opens at the start of a value
 * (O'Brien is not a quote), and inside double quotes a backslash escapes the next char.
 * Calls `onPlain(i, ch)` for every character outside quotes; stop by returning true.
 */
function scanUnquoted(line: string, openers: string, onPlain: (i: number, ch: string) => boolean | void): void {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (quote === '"' && ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if ((ch === '"' || ch === "'") && (i === 0 || openers.includes(line[i - 1]!))) {
      quote = ch;
      continue;
    }
    if (onPlain(i, ch)) return;
  }
}

export function stripComment(line: string): string {
  let cut = line.length;
  scanUnquoted(line, " \t[,:", (i, ch) => {
    if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
      cut = i;
      return true;
    }
    return false;
  });
  return line.slice(0, cut);
}

export function scalar(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && v[0] === v[v.length - 1] && (v[0] === '"' || v[0] === "'")) {
    const inner = v.slice(1, -1);
    if (v[0] === '"') {
      try {
        const parsed: unknown = JSON.parse(v);
        return typeof parsed === "string" ? parsed : inner;
      } catch {
        return inner;
      }
    }
    return inner.split("''").join("'");
  }
  return v;
}

export function inlineList(value: string): string[] {
  let inner = value.trim().slice(1);
  if (inner.endsWith("]")) inner = inner.slice(0, -1);
  const items: string[] = [];
  let start = 0;
  // Quotes open only at the start of an item: [Sean O'Brien, bob]
  scanUnquoted(inner, " \t,", (i, ch) => {
    if (ch === ",") {
      items.push(inner.slice(start, i));
      start = i + 1;
    }
    return false;
  });
  items.push(inner.slice(start));
  return items.filter((x) => x.trim()).map(scalar);
}

/** Index of the line closing the front matter that starts at line 0, or -1. */
function closingLine(ls: readonly string[]): number {
  for (let i = 1; i < ls.length; i++) {
    const t = ls[i]!.trim();
    if (t === "---" || t === "...") return i;
  }
  return -1;
}

export interface SplitResult {
  /** Front matter lines, or null when there is none (or it is unterminated). */
  lines: string[] | null;
  body: string;
  error: string | null;
}

export function splitFrontMatter(text: string): SplitResult {
  const norm = text.split("\r\n").join("\n");
  const ls = norm.split("\n");
  if (ls[0]!.trim() !== "---") return { lines: null, body: norm, error: null };
  const end = closingLine(ls);
  if (end < 0) return { lines: null, body: text, error: "front matter is not terminated by '---'" };
  return { lines: ls.slice(1, end), body: ls.slice(end + 1).join("\n"), error: null };
}

export function parseFrontMatter(fmLines: readonly string[]): { data: FrontMatter; errors: string[] } {
  const data: FrontMatter = {};
  const errors: string[] = [];
  let key: string | null = null;
  for (const raw of fmLines) {
    const line = stripComment(raw).trimEnd();
    if (!line.trim()) continue;
    const stripped = line.trim();
    if (stripped === "-" || stripped.startsWith("- ")) {
      if (key === null) {
        errors.push(`list item without a key: '${raw.trim()}'`);
        continue;
      }
      if (data[key] == null) data[key] = [];
      const current = data[key];
      if (!Array.isArray(current)) {
        errors.push(`${key}: mixes a value and list items`);
        continue;
      }
      current.push(scalar(stripped.slice(1)));
      continue;
    }
    if (line[0] === " " || line[0] === "\t") {
      errors.push(`nested values are not supported: '${raw.trim()}'`);
      continue;
    }
    const m = KEY_LINE_RE.exec(line);
    if (!m) {
      errors.push(`cannot parse front matter line: '${raw.trim()}'`);
      continue;
    }
    key = m[1]!;
    const value = m[2]!.trim();
    if (!value) data[key] = null;
    else if (value.startsWith("[")) data[key] = inlineList(value);
    else data[key] = scalar(value);
  }
  return { data, errors };
}

function fmtScalar(value: string): string {
  const s = String(value);
  if (
    s === "" ||
    s !== s.trim() ||
    /[:#[\]{},&*!|>'"%@`\\]/.test(s) ||
    /[\u0000-\u001f\u007f]/.test(s) || // control characters (newlines, tabs) must be escaped
    s[0] === "-" ||
    s[0] === "?"
  ) {
    return JSON.stringify(s); // a JSON string is a valid YAML double-quoted scalar
  }
  return s;
}

export function fmtValue(value: FmValue | undefined): string {
  if (value == null) return "";
  if (Array.isArray(value)) return "[" + value.map(fmtScalar).join(", ") + "]";
  return fmtScalar(value);
}

function isContinuation(line: string): boolean {
  const t = line.trim();
  return t === "" || t.startsWith("#") || line[0] === " " || line[0] === "\t" || t.startsWith("-");
}

/** Rewrite only the given keys, keeping key order, inline comments and surrounding lines. */
export function setFrontMatter(text: string, updates: Record<string, FmValue>): string {
  const norm = text.split("\r\n").join("\n");
  const ls = norm.split("\n");
  if (ls[0]!.trim() !== "---") {
    const block = ["---", ...Object.entries(updates).map(([k, v]) => `${k}: ${fmtValue(v)}`.trimEnd()), "---", ""];
    return block.join("\n") + norm;
  }
  const end = closingLine(ls);
  if (end < 0) throw new AdrError("front matter is not terminated by '---'");
  const pending = new Map(Object.entries(updates));
  const result = [ls[0]!];
  let i = 1;
  while (i < end) {
    const line = ls[i]!;
    const m = KEY_PREFIX_RE.exec(line);
    if (m && pending.has(m[1]!)) {
      const key = m[1]!;
      // The old value may continue over block-list items, including blank and comment
      // lines between them; trailing blank/comment lines belong to what follows.
      let j = i + 1;
      while (j < end && isContinuation(ls[j]!)) j++;
      while (j > i + 1 && (ls[j - 1]!.trim() === "" || ls[j - 1]!.trim().startsWith("#"))) j--;
      const rest = line.slice(m[0].length);
      const comment = rest.slice(stripComment(rest).length);
      let newLine = `${key}: ${fmtValue(pending.get(key))}`.trimEnd();
      pending.delete(key);
      if (comment.trim()) newLine += "  " + comment.trim();
      result.push(newLine);
      i = j;
      continue;
    }
    result.push(line);
    i++;
  }
  for (const [key, value] of pending) result.push(`${key}: ${fmtValue(value)}`.trimEnd());
  result.push(...ls.slice(end));
  return result.join("\n");
}
