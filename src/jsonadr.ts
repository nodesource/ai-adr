// JSON-ADR v1: the ADR interchange format defined by adrs
// (https://github.com/joshrotenberg/adrs, schema/json-adr/v1.json). It is the only ADR
// format with both an exporter and an importer in the wild, so adrctl uses it for
// `export` and as the format of decision packs: sets of ADRs teams adopt with `import`.
//
// Output follows the schema strictly. Input is read leniently, because adrs 0.12 itself
// exports `consequences` as a plain string and capitalized statuses ("Proposed").

import { createHash } from "node:crypto";
import { h2Headings, h3Subsections, type Adr } from "./adr.ts";
import { fmtValue } from "./frontmatter.ts";
import { AdrError, baseName, parseId } from "./util.ts";

export const JSON_ADR_SCHEMA = "https://raw.githubusercontent.com/joshrotenberg/adrs/main/schema/json-adr/v1.json";
export const JSON_ADR_VERSION = "1.0.0";

export interface JsonAdrOption {
  name: string;
  description?: string;
  pros?: string[];
  cons?: string[];
}

export interface JsonAdrLink {
  type: string;
  target: number;
  description?: string;
}

export type JsonAdrConsequences = string[] | { positive?: string[]; negative?: string[]; risks?: string[] };

export interface JsonAdr {
  number: number;
  title: string;
  status: string;
  date: string;
  deciders?: string[];
  consulted?: string[];
  informed?: string[];
  tags?: string[];
  source_uri?: string;
  context?: string;
  decision_drivers?: string[];
  considered_options?: JsonAdrOption[];
  decision?: string;
  /** A plain string breaks the schema, but adrs itself exports one, so it is accepted on input. */
  consequences?: JsonAdrConsequences | string;
  confirmation?: string;
  links?: JsonAdrLink[];
  custom_sections?: Record<string, string>;
  path?: string;
}

export interface JsonAdrBulk {
  $schema?: string;
  version: string;
  generated_at?: string;
  tool?: { name: string; version: string };
  repository?: { name?: string; adr_directory?: string };
  adrs: JsonAdr[];
}

/** A decision pack: a JSON-ADR document, identified by its repository (or tool) name. */
export interface Pack {
  name: string;
  version: string;
  items: JsonAdr[];
}

/** MADR sections that map onto JSON-ADR fields; any other '##' section is a custom section. */
const MAPPED_SECTIONS = new Set([
  "Context and Problem Statement",
  "Decision Drivers",
  "Considered Options",
  "Decision Outcome",
  "Pros and Cons of the Options",
]);

/** Custom section that carries adrctl's scope (repos/paths), which JSON-ADR has no field for. */
export const SCOPE_SECTION = "Scope";

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.map(str).map((s) => s.trim()).filter(Boolean) : [];
}

function normStatus(s: string): string {
  const v = s.trim().toLowerCase();
  if (!v) return "proposed";
  return v.startsWith("superseded") ? "superseded" : v;
}

function normalizeItem(r: unknown, where: string): JsonAdr {
  if (!isRecord(r)) throw new AdrError(`${where} is not an object`);
  const number = r["number"];
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) {
    throw new AdrError(`${where}: "number" must be a positive integer`);
  }
  const title = str(r["title"]).trim();
  if (!title) throw new AdrError(`${where}: "title" is required`);
  const item: JsonAdr = { number, title, status: normStatus(str(r["status"])), date: str(r["date"]).trim() };
  for (const key of ["deciders", "consulted", "informed", "tags", "decision_drivers"] as const) {
    const v = strList(r[key]);
    if (v.length) item[key] = v;
  }
  for (const key of ["source_uri", "context", "decision", "confirmation", "path"] as const) {
    const v = str(r[key]).trim();
    if (v) item[key] = v;
  }
  if (Array.isArray(r["considered_options"])) {
    const options: JsonAdrOption[] = [];
    for (const o of r["considered_options"]) {
      if (!isRecord(o) || !str(o["name"]).trim()) continue;
      const opt: JsonAdrOption = { name: str(o["name"]).trim() };
      const description = str(o["description"]).trim();
      if (description) opt.description = description;
      const pros = strList(o["pros"]);
      const cons = strList(o["cons"]);
      if (pros.length) opt.pros = pros;
      if (cons.length) opt.cons = cons;
      options.push(opt);
    }
    if (options.length) item.considered_options = options;
  }
  const c = r["consequences"];
  if (typeof c === "string" && c.trim()) item.consequences = c.trim();
  else if (Array.isArray(c)) {
    const list = strList(c);
    if (list.length) item.consequences = list;
  } else if (isRecord(c)) {
    const structured: { positive?: string[]; negative?: string[]; risks?: string[] } = {};
    for (const key of ["positive", "negative", "risks"] as const) {
      const v = strList(c[key]);
      if (v.length) structured[key] = v;
    }
    if (Object.keys(structured).length) item.consequences = structured;
  }
  if (Array.isArray(r["links"])) {
    const links: JsonAdrLink[] = [];
    for (const l of r["links"]) {
      if (!isRecord(l) || !str(l["type"]) || typeof l["target"] !== "number") continue;
      const link: JsonAdrLink = { type: str(l["type"]), target: l["target"] };
      if (str(l["description"])) link.description = str(l["description"]);
      links.push(link);
    }
    if (links.length) item.links = links;
  }
  if (isRecord(r["custom_sections"])) {
    const custom: Record<string, string> = {};
    for (const [k, v] of Object.entries(r["custom_sections"])) if (str(v).trim()) custom[k] = str(v).trim();
    if (Object.keys(custom).length) item.custom_sections = custom;
  }
  return item;
}

/** Parse a JSON-ADR document (bulk export or single ADR) as a pack. */
export function readPack(text: string, label: string): Pack {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^﻿/, ""));
  } catch (err) {
    throw new AdrError(`${label} is not valid JSON: ${(err as Error).message}`);
  }
  if (!isRecord(data)) throw new AdrError(`${label} is not a JSON-ADR document (expected an object)`);
  if (data["version"] !== JSON_ADR_VERSION) {
    throw new AdrError(`${label}: unsupported JSON-ADR version ${JSON.stringify(data["version"])} (expected "${JSON_ADR_VERSION}")`);
  }
  const raw = Array.isArray(data["adrs"]) ? data["adrs"] : isRecord(data["adr"]) ? [data["adr"]] : null;
  if (!raw) throw new AdrError(`${label}: a JSON-ADR document needs an "adrs" list or an "adr" object`);
  const items = raw.map((r, i) => normalizeItem(r, `${label} entry ${i + 1}`));
  const tool = isRecord(data["tool"]) ? data["tool"] : {};
  const repo = isRecord(data["repository"]) ? data["repository"] : {};
  // The pack's identity: its repository name, else its file name (or, for a generic
  // pack.json, its directory). Never the exporting tool's name, which many packs share.
  const stem = baseName(label).replace(/\.json$/i, "");
  const parent = baseName(label.slice(0, Math.max(0, label.length - baseName(label).length - 1)));
  const name = str(repo["name"]).trim() || (stem.toLowerCase() === "pack" && parent ? parent : stem);
  return { name, version: str(tool["version"]).trim(), items };
}

/** The stable identity of a pack entry: its source URI, else pack name and number. */
export function packKey(pack: Pack, item: JsonAdr): string {
  return item.source_uri ?? `${pack.name}#${item.number}`;
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (isRecord(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) out[k] = canonical(v[k]);
    return out;
  }
  return v;
}

/**
 * Fingerprint of a pack entry's content, recorded on import so `import --check` can tell
 * when the pack has changed it. Numbering, status, date and path are left out: they are
 * bookkeeping, not content.
 */
export function itemHash(item: JsonAdr): string {
  const { number: _n, status: _s, date: _d, path: _p, ...content } = item;
  return createHash("sha256").update(JSON.stringify(canonical(content)), "utf8").digest("hex").slice(0, 12);
}

// ---------------------------------------------------------------------------
// MADR -> JSON-ADR
// ---------------------------------------------------------------------------

/** Section text without HTML comments (template guidance) and surplus blank lines. */
export function cleanText(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * True for text that is only what a template leaves once its guidance comments are
 * stripped: `Chosen option: "", because .`, a bare `Good, because`, and the like.
 */
export function isTemplateResidue(text: string): boolean {
  return (
    text
      .replace(/\b(chosen option|good|bad|neutral|because)\b/gi, "")
      .replace(/[\s"'`:.,;*-]/g, "") === ""
  );
}

/** Bullet items of a Markdown list (continuation lines joined; template residue dropped). */
export function bullets(text: string): string[] {
  const out: string[] = [];
  for (const raw of cleanText(text).split("\n")) {
    const m = /^\s*[*-]\s+(.*)$/.exec(raw);
    if (m) out.push(m[1]!.trim());
    else if (out.length && /^\s{2,}\S/.test(raw)) out[out.length - 1] += " " + raw.trim();
  }
  return out.filter((v) => v && !isTemplateResidue(v));
}

/** The part of a section before its first '###' subsection. */
export function leadText(text: string): string {
  const i = text.search(/^### /m);
  return i < 0 ? text : text.slice(0, i);
}

const GOOD = /^good, because\b\s*/i;
const BAD = /^bad, because\b\s*/i;

function optionsOf(adr: Adr): JsonAdrOption[] {
  const byName = new Map<string, JsonAdrOption>();
  const order: string[] = [];
  const get = (name: string): JsonAdrOption => {
    const key = name.toLowerCase();
    let o = byName.get(key);
    if (!o) {
      o = { name };
      byName.set(key, o);
      order.push(key);
    }
    return o;
  };
  for (const name of bullets(adr.section("Considered Options"))) get(name);
  for (const { heading, body } of h3Subsections(adr.section("Pros and Cons of the Options"))) {
    const name = cleanText(heading);
    if (!name) continue;
    const o = get(name);
    const description: string[] = [];
    for (const line of cleanText(body).split("\n")) {
      const b = /^\s*[*-]\s+(.*)$/.exec(line);
      const text = (b ? b[1]! : line).trim();
      if (!text || isTemplateResidue(text)) continue;
      if (b && GOOD.test(text)) (o.pros ??= []).push(text.replace(GOOD, ""));
      else if (b && BAD.test(text)) (o.cons ??= []).push(text.replace(BAD, ""));
      else description.push(b ? `- ${text}` : text);
    }
    if (description.length) o.description = description.join("\n");
  }
  return order.map((k) => byName.get(k)!);
}

function consequencesOf(adr: Adr): JsonAdrConsequences | undefined {
  const items = bullets(adr.section("Consequences"));
  if (!items.length) return undefined;
  if (items.every((i) => GOOD.test(i) || BAD.test(i))) {
    const positive = items.filter((i) => GOOD.test(i)).map((i) => i.replace(GOOD, ""));
    const negative = items.filter((i) => BAD.test(i)).map((i) => i.replace(BAD, ""));
    return { ...(positive.length ? { positive } : {}), ...(negative.length ? { negative } : {}) };
  }
  return items;
}

/**
 * One ADR as a JSON-ADR object, valid against the schema. With `adrsCompat`, consequences
 * are written as one string instead: adrs 0.12 imports nothing else there, although its
 * own schema allows only a list or an object.
 */
export function adrToJsonAdr(adr: Adr, opts: { dir: string; baseUrl?: string; adrsCompat?: boolean }): JsonAdr {
  const item: JsonAdr = { number: adr.number, title: adr.title, status: adr.status || "proposed", date: String(adr.meta["date"] ?? "") };
  const lists: [keyof JsonAdr & ("deciders" | "consulted" | "informed" | "tags"), string][] = [
    ["deciders", "decision-makers"],
    ["consulted", "consulted"],
    ["informed", "informed"],
    ["tags", "tags"],
  ];
  for (const [key, field] of lists) {
    const v = adr.lst(field);
    if (v.length) item[key] = v;
  }
  const source = opts.baseUrl ? `${opts.baseUrl.replace(/\/+$/, "")}/${adr.filename}` : String(adr.meta["source"] ?? "");
  if (/^[a-z][a-z0-9+.-]*:\S+$/i.test(source)) item.source_uri = source;
  const context = cleanText(adr.section("Context and Problem Statement"));
  if (context) item.context = context;
  const drivers = bullets(adr.section("Decision Drivers"));
  if (drivers.length) item.decision_drivers = drivers;
  const options = optionsOf(adr);
  if (options.length) item.considered_options = options;
  const decision = cleanText(leadText(adr.section("Decision Outcome")));
  if (decision && !isTemplateResidue(decision)) item.decision = decision;
  const consequences = consequencesOf(adr);
  if (consequences && opts.adrsCompat) item.consequences = bullets(adr.section("Consequences")).join("\n");
  else if (consequences) item.consequences = consequences;
  const confirmation = cleanText(adr.section("Confirmation"));
  if (confirmation) item.confirmation = confirmation;

  const links: JsonAdrLink[] = [];
  for (const [field, type] of [
    ["supersedes", "supersedes"],
    ["superseded-by", "superseded-by"],
    ["related", "relates-to"],
  ] as const) {
    for (const target of adr.refs(field)) links.push({ type, target });
  }
  if (links.length) item.links = links;

  const custom: Record<string, string> = {};
  for (const heading of h2Headings(adr.body)) {
    if (MAPPED_SECTIONS.has(heading)) continue;
    const text = cleanText(adr.section(heading));
    if (text) custom[heading] = text;
  }
  const repos = adr.repos;
  if (adr.paths.length || repos.length !== 1 || repos[0] !== "*") {
    custom[SCOPE_SECTION] = [`- repos: ${repos.join(", ")}`, ...(adr.paths.length ? [`- paths: ${adr.paths.join(", ")}`] : [])].join("\n");
  }
  if (Object.keys(custom).length) item.custom_sections = custom;
  item.path = `${opts.dir}/${adr.filename}`;
  return item;
}

// ---------------------------------------------------------------------------
// JSON-ADR -> MADR (import)
// ---------------------------------------------------------------------------

export interface ImportMeta {
  number: number;
  date: string;
  source: string;
  sourcePack: string;
  sourceHash: string;
  related: string[];
  /** Human-readable origin for More Information, e.g. "sourcerer-node-production@0.1.0". */
  label: string;
}

/** repos/paths from a Scope custom section ("- repos: a, b" / "- paths: x"). */
export function parseScope(text: string | undefined): { repos: string[]; paths: string[] } {
  const scope = { repos: [] as string[], paths: [] as string[] };
  for (const line of (text ?? "").split("\n")) {
    const m = /^\s*[*-]?\s*(repos|paths)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const values = m[2]!.split(",").map((v) => v.trim().replace(/^`|`$/g, "")).filter(Boolean);
    scope[m[1]!.toLowerCase() as "repos" | "paths"].push(...values);
  }
  return scope;
}

function stripLead(text: string, re: RegExp): string {
  return text.replace(re, "");
}

/** Render a pack entry as a new, proposed MADR 4 ADR with provenance front matter. */
export function renderImported(item: JsonAdr, meta: ImportMeta): string {
  const scope = parseScope(item.custom_sections?.[SCOPE_SECTION]);
  const out: string[] = [
    "---",
    `number: ${meta.number}`,
    "status: proposed",
    `date: ${meta.date}`,
    "decision-makers: []",
    `consulted: ${fmtValue(item.consulted ?? [])}`,
    `informed: ${fmtValue(item.informed ?? [])}`,
    `tags: ${fmtValue(item.tags ?? [])}`,
    `repos: ${fmtValue(scope.repos.length ? scope.repos : ["*"])}`,
    `paths: ${fmtValue(scope.paths)}`,
    "supersedes: []",
    "superseded-by:",
    `related: ${fmtValue(meta.related)}`,
    `source: ${fmtValue(meta.source)}`,
    `source-pack: ${fmtValue(meta.sourcePack)}`,
    `source-hash: ${fmtValue(meta.sourceHash)}`,
    "---",
    "",
    `# ${item.title}`,
    "",
    "## Context and Problem Statement",
    "",
    item.context ?? "<!-- Describe the context and problem. -->",
    "",
  ];
  if (item.decision_drivers?.length) {
    out.push("## Decision Drivers", "", ...item.decision_drivers.map((d) => `* ${d}`), "");
  }
  out.push("## Considered Options", "");
  const options = item.considered_options ?? [];
  if (options.length) out.push(...options.map((o) => `* ${o.name}`));
  else out.push("* <!-- option 1 -->", "* <!-- option 2 -->");
  out.push("", "## Decision Outcome", "");
  out.push(item.decision ?? 'Chosen option: "<!-- one of the considered options -->", because <!-- justification -->.');
  out.push("", "### Consequences", "");
  const c = item.consequences;
  if (typeof c === "string") out.push(c);
  else if (Array.isArray(c)) out.push(...c.map((x) => (/^[*-]\s/.test(x) ? x : `* ${x}`)));
  else if (c) {
    out.push(...(c.positive ?? []).map((x) => `* Good, because ${stripLead(x, GOOD)}`));
    out.push(...(c.negative ?? []).map((x) => `* Bad, because ${stripLead(x, BAD)}`));
    out.push(...(c.risks ?? []).map((x) => `* Risk: ${x}`));
  } else {
    out.push("* Good, because <!-- positive consequence -->", "* Bad, because <!-- negative consequence -->");
  }
  out.push("", "### Confirmation", "", item.confirmation ?? "<!-- Concrete, checkable rules reviewers can verify. -->", "");
  const detailed = options.filter((o) => o.description || o.pros?.length || o.cons?.length);
  if (detailed.length) {
    out.push("## Pros and Cons of the Options", "");
    for (const o of detailed) {
      out.push(`### ${o.name}`, "");
      if (o.description) out.push(o.description, "");
      const args = [
        ...(o.pros ?? []).map((p) => `* Good, because ${stripLead(p, GOOD)}`),
        ...(o.cons ?? []).map((p) => `* Bad, because ${stripLead(p, BAD)}`),
      ];
      if (args.length) out.push(...args, "");
    }
  }
  const custom = item.custom_sections ?? {};
  for (const [heading, text] of Object.entries(custom)) {
    if (heading === SCOPE_SECTION || heading === "More Information") continue;
    out.push(`## ${heading}`, "", text, "");
  }
  out.push("## More Information", "");
  if (custom["More Information"]) out.push(custom["More Information"], "");
  out.push(`Imported with \`adrctl import\` from ${meta.label}: ${meta.source}`, "");
  return out.join("\n");
}

/** An ADR's number from a reference like "ADR-0007", or null. */
export function refNumber(ref: string | undefined): number | null {
  if (!ref) return null;
  try {
    return parseId(ref);
  } catch {
    return null;
  }
}
