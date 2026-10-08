import * as path from "node:path";
import { parseFrontMatter, splitFrontMatter, type FrontMatter } from "./frontmatter.ts";
import { AdrError, baseName, fmtId, listMarkdown, parseId, readText } from "./util.ts";

export const VERSION = "0.3.0";
export const CONFIG_NAME = ".adr.json";
export const DEFAULT_BRANCH = "main";
/** ADR directory of a shared ADR repository (the layout `adrctl init` creates). */
export const DEFAULT_DIR = "decisions";
/** ADR directory for ADRs kept inside a code repository: MADR's own convention. */
export const LOCAL_DEFAULT_DIR = "docs/decisions";
/** Where existing ADRs are looked for in a repository with no configuration. */
export const FALLBACK_DIRS = ["docs/decisions", "docs/adr", "doc/adr", "decisions", "adr"] as const;

export const STATUSES = ["proposed", "accepted", "rejected", "deprecated", "superseded"] as const;
export const LIST_FIELDS = [
  "decision-makers",
  "consulted",
  "informed",
  "tags",
  "repos",
  "paths",
  "supersedes",
  "related",
] as const;
export const KNOWN_FIELDS: ReadonlySet<string> = new Set([
  ...LIST_FIELDS,
  "status",
  "date",
  "superseded-by",
  "review-by",
  // `number` is required by adrs (it skips MADR files without it); `title` is written by adrs too.
  "number",
  "title",
  // Provenance of an ADR imported from a decision pack (see `adrctl import`).
  "source",
  "source-pack",
  "source-hash",
]);
export const REQUIRED_SECTIONS = ["Context and Problem Statement", "Decision Outcome"] as const;

export const FILENAME_RE = /^(\d{4,})-([a-z0-9][a-z0-9-]*)\.md$/;
export const CLAIM_BRANCH_RE = /^adr\/(\d{4,})-/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Global regex: use only with String.replace/matchAll (never .test, which is stateful). */
export const ADR_REF_RE = /\bADR-(\d{1,6})\b/gi;
export const INDEX_START = "<!-- adrctl:index:start -->";
export const INDEX_END = "<!-- adrctl:index:end -->";

export interface AdrSummary {
  id: string;
  number: number;
  title: string;
  status: string;
  date: string | null;
  tags: string[];
  repos: string[];
  paths: string[];
  supersedes: string[];
  superseded_by: string[];
  path: string;
}

export class Adr {
  number: number;
  slug: string;
  path: string;
  meta: FrontMatter;
  title: string;
  body: string;
  /** '##' sections and '###' subsections by heading; a '##' section includes its subsections. */
  sections: Map<string, string>;
  problems: string[];

  constructor(init: {
    number: number;
    slug: string;
    path: string;
    meta: FrontMatter;
    title: string;
    body: string;
    sections: Map<string, string>;
    problems: string[];
  }) {
    this.number = init.number;
    this.slug = init.slug;
    this.path = init.path;
    this.meta = init.meta;
    this.title = init.title;
    this.body = init.body;
    this.sections = init.sections;
    this.problems = init.problems;
  }

  get id(): string {
    return fmtId(this.number);
  }

  get filename(): string {
    return baseName(this.path);
  }

  get status(): string {
    return String(this.meta["status"] ?? "").trim().toLowerCase();
  }

  section(name: string): string {
    return this.sections.get(name) ?? "";
  }

  lst(key: string): string[] {
    const value = this.meta[key];
    if (value == null || value === "") return [];
    if (Array.isArray(value)) return value.map(String).filter((v) => v.trim());
    return [String(value)];
  }

  refs(key: string): number[] {
    const outRefs: number[] = [];
    for (const item of this.lst(key)) {
      try {
        outRefs.push(parseId(item));
      } catch (err) {
        if (!(err instanceof AdrError)) throw err;
      }
    }
    return outRefs;
  }

  get repos(): string[] {
    const r = this.lst("repos");
    return r.length ? r : ["*"];
  }

  get paths(): string[] {
    return this.lst("paths");
  }

  summary(): AdrSummary {
    const date = this.meta["date"];
    return {
      id: this.id,
      number: this.number,
      title: this.title,
      status: this.status,
      date: typeof date === "string" ? date : null,
      tags: this.lst("tags"),
      repos: this.repos,
      paths: this.paths,
      supersedes: this.refs("supersedes").map(fmtId),
      superseded_by: this.refs("superseded-by").map(fmtId),
      path: this.path,
    };
  }
}

/**
 * Strip a restated ADR id from a title: "ADR-0012: Use X" or adr-tools' "12. Use X"
 * (only when the bare number is this ADR's own). "12-factor config" or "2.0 API" stay.
 */
export function cleanTitle(title: string, number?: number): string {
  const prefixed = title.replace(/^ADR[- ]?\d+\s*[:.-]\s*/i, "");
  if (prefixed !== title || number === undefined) return prefixed;
  const own = new RegExp(`^0*${number}[.:]\\s+`);
  return title.replace(own, "");
}

export function parseSections(body: string, number?: number): { title: string; sections: Map<string, string> } {
  let title = "";
  const sections = new Map<string, string>();
  let h2: string | null = null;
  let h3: string | null = null;
  let buf2: string[] = [];
  let buf3: string[] = [];
  let inCode = false;

  const close3 = (): void => {
    if (h3 !== null && !sections.has(h3)) sections.set(h3, buf3.join("\n").trim());
  };

  for (const line of body.split("\n")) {
    if (line.trimStart().startsWith("```")) inCode = !inCode;
    if (!inCode && line.startsWith("# ") && !title) {
      title = line.slice(2).trim();
      continue;
    }
    if (!inCode && line.startsWith("## ")) {
      close3();
      if (h2 !== null) sections.set(h2, buf2.join("\n").trim());
      h2 = line.slice(3).trim();
      buf2 = [];
      h3 = null;
      buf3 = [];
      continue;
    }
    if (!inCode && line.startsWith("### ") && h2 !== null) {
      close3();
      h3 = line.slice(4).trim();
      buf3 = [];
      buf2.push(line);
      continue;
    }
    if (h2 !== null) buf2.push(line);
    if (h3 !== null) buf3.push(line);
  }
  close3();
  if (h2 !== null) sections.set(h2, buf2.join("\n").trim());
  return { title: cleanTitle(title, number), sections };
}

/** The '##' headings of an ADR body, in order (outside code fences). */
export function h2Headings(body: string): string[] {
  const out: string[] = [];
  let inCode = false;
  for (const line of body.split("\n")) {
    if (line.trimStart().startsWith("```")) inCode = !inCode;
    else if (!inCode && line.startsWith("## ")) out.push(line.slice(3).trim());
  }
  return out;
}

/** Split a section's text into its '###' subsections, in order. */
export function h3Subsections(text: string): { heading: string; body: string }[] {
  const out: { heading: string; body: string }[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("### ")) {
      if (current) out.push({ heading: current.heading, body: current.lines.join("\n").trim() });
      current = { heading: line.slice(4).trim(), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) out.push({ heading: current.heading, body: current.lines.join("\n").trim() });
  return out;
}

export function parseAdr(text: string, filePath: string, number: number, slug: string): Adr {
  const { lines: fmLines, body, error } = splitFrontMatter(text);
  const problems: string[] = error ? [error] : [];
  let meta: FrontMatter = {};
  if (fmLines === null && !error) {
    problems.push("missing YAML front matter");
  } else if (fmLines !== null) {
    const parsed = parseFrontMatter(fmLines);
    meta = parsed.data;
    problems.push(...parsed.errors);
  }
  const { title, sections } = parseSections(body, number);
  return new Adr({ number, slug, path: filePath, meta, title, body, sections, problems });
}

export function loadAdrFile(filePath: string): Adr | null {
  const m = FILENAME_RE.exec(baseName(filePath));
  if (!m) return null;
  return parseAdr(readText(filePath), filePath, Number.parseInt(m[1]!, 10), m[2]!);
}

export function loadAdrs(adrDir: string): Adr[] {
  const adrs: Adr[] = [];
  for (const name of listMarkdown(adrDir)) {
    const adr = loadAdrFile(path.join(adrDir, name));
    if (adr) adrs.push(adr);
  }
  return adrs.sort((a, b) => a.number - b.number || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/**
 * Find an ADR by id (12, ADR-0012) or, to tell apart two files that share a number,
 * by file name (0012-use-x.md, with or without a directory).
 */
export function findAdr(adrs: readonly Adr[], ident: string | number): Adr {
  const name = baseName(String(ident));
  if (FILENAME_RE.test(name)) {
    const exact = adrs.find((a) => a.filename === name);
    if (exact) return exact;
  }
  const number = parseId(ident);
  const matches = adrs.filter((a) => a.number === number);
  if (matches.length === 0) throw new AdrError(`${fmtId(number)} not found`);
  if (matches.length > 1) {
    const names = matches.map((a) => a.filename);
    throw new AdrError(`${fmtId(number)} is ambiguous (${names.join(", ")}); pass the file name instead, e.g. ${names[1]}`);
  }
  return matches[0]!;
}

export function numbersInNames(names: Iterable<string>): Set<number> {
  const nums = new Set<number>();
  for (const name of names) {
    const m = FILENAME_RE.exec(baseName(name.trim()));
    if (m) nums.add(Number.parseInt(m[1]!, 10));
  }
  return nums;
}
