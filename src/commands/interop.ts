// Interoperability: export (JSON-ADR), import (decision packs), detect (existing ADR tooling).

import * as path from "node:path";
import { DATE_RE, FILENAME_RE, findAdr, FALLBACK_DIRS, loadAdrs, VERSION, type Adr } from "../adr.ts";
import { emit, type Args } from "../args.ts";
import { parseFrontMatter, splitFrontMatter } from "../frontmatter.ts";
import {
  adrToJsonAdr,
  itemHash,
  JSON_ADR_SCHEMA,
  JSON_ADR_VERSION,
  packKey,
  readPack,
  refNumber,
  renderImported,
  type JsonAdr,
  type JsonAdrBulk,
  type Pack,
} from "../jsonadr.ts";
import { resolvePackSource, type PackSource } from "../packs.ts";
import {
  branchDiffNames,
  branchMerged,
  makeFreshWorktree,
  nextNumber,
  removeWorktree,
  requireAdrs,
  resolveStore,
  sync,
  toolDir,
  type Store,
} from "../store.ts";
import {
  AdrError,
  exists,
  fmtId,
  git,
  gitToplevel,
  lines,
  run,
  isDir,
  isFile,
  listMarkdown,
  out,
  pad4,
  readText,
  resolvePath,
  slugify,
  splitCsv,
  today,
  writeText,
} from "../util.ts";

/** "org/repo" from a git URL or path, for a pack's repository name. */
function repoName(repo: string): string {
  const parts = repo.replace(/\.git$/, "").split(/[/:\\]/).filter(Boolean);
  return parts.slice(-2).join("/") || repo;
}

function offlineRequested(args: Args): boolean {
  return args.offline || !["", "0", "false"].includes(process.env["ADRCTL_OFFLINE"] ?? "");
}

// ---------------------------------------------------------------------------
// export
// ---------------------------------------------------------------------------

export function cmdExport(args: Args): number {
  const store = resolveStore(args);
  let adrs = requireAdrs(store);
  if (args.ids?.length) adrs = args.ids.map((id) => findAdr(adrs, id));
  const wanted = new Set(splitCsv(args.status).map((s) => s.toLowerCase()));
  if (wanted.size) adrs = adrs.filter((a) => wanted.has(a.status));
  const bad = adrs.filter((a) => !a.title || !DATE_RE.test(String(a.meta["date"] ?? "")));
  if (bad.length) {
    throw new AdrError(`JSON-ADR needs a title and a YYYY-MM-DD date; fix ${bad.map((a) => a.filename).join(", ")} (see \`adrctl validate\`)`);
  }
  const doc: JsonAdrBulk = {
    $schema: JSON_ADR_SCHEMA,
    version: JSON_ADR_VERSION,
    tool: { name: "adrctl", version: VERSION },
    repository: { name: args.repoName || (store.repo ? repoName(store.repo) : store.project), adr_directory: store.dir },
    adrs: adrs.map((a) => adrToJsonAdr(a, { dir: store.dir, baseUrl: args.baseUrl, adrsCompat: args.adrsCompat })),
  };
  const text = JSON.stringify(doc, null, 2) + "\n";
  if (!args.output) {
    process.stdout.write(text);
    return 0;
  }
  const file = path.resolve(resolvePath(args.chdir ?? process.cwd()), args.output);
  writeText(file, text);
  emit(args, { file, count: adrs.length }, () => out(`wrote ${adrs.length} ADRs to ${file}`));
  return 0;
}

// ---------------------------------------------------------------------------
// import
// ---------------------------------------------------------------------------

function loadPack(args: Args): { pack: Pack; source: PackSource; label: string } {
  const source = resolvePackSource(args.source ?? "", {
    cwd: resolvePath(args.chdir ?? process.cwd()),
    packPath: args.packPath,
    ref: args.ref,
    offline: offlineRequested(args),
  });
  const pack = readPack(readText(source.file), source.file);
  return { pack, source, label: pack.version ? `${pack.name}@${pack.version}` : pack.name };
}

function tail(uri: string): string {
  return uri.split(/[/#:]/).pop() ?? uri;
}

/** Match a --select value against a pack entry: its number, title, source URI or the URI's last part. */
function matches(pack: Pack, item: JsonAdr, sel: string): boolean {
  const key = packKey(pack, item);
  return (
    sel === String(item.number) ||
    slugify(sel) === slugify(item.title) ||
    sel === key ||
    tail(key) === sel ||
    tail(key).endsWith(`.${sel}`)
  );
}

function selectItems(pack: Pack, select: string[]): JsonAdr[] {
  if (!select.length) return pack.items;
  const chosen: JsonAdr[] = [];
  for (const sel of select) {
    const found = pack.items.filter((i) => matches(pack, i, sel));
    if (!found.length) throw new AdrError(`'${sel}' matches nothing in pack ${pack.name}; see \`adrctl import <source> --list\``);
    for (const i of found) if (!chosen.includes(i)) chosen.push(i);
  }
  return chosen;
}

/** source -> ADR id, for ADRs already imported from anywhere. */
function importedSources(adrs: readonly Adr[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const a of adrs) {
    const src = String(a.meta["source"] ?? "");
    if (src) map.set(src, a.id);
  }
  return map;
}

/**
 * source -> "ADR-NNNN (pending on <branch>)" for ADRs imported on unmerged proposal
 * branches, so a second import (by a teammate, or a retry) does not duplicate them.
 */
function pendingSources(store: Store): Map<string, string> {
  const map = new Map<string, string>();
  if (!store.shared || !store.hasRemote()) return map;
  for (const ref of lines(git(["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/adr/"], store.root, false))) {
    const added = branchDiffNames(store, ref, { filter: "A" });
    if (!added.length || branchMerged(store, ref, added)) continue;
    for (const file of added) {
      const m = FILENAME_RE.exec(path.posix.basename(file));
      if (!m) continue;
      const content = run(["git", "show", store.treePath(ref, file)], { cwd: store.root, check: false }).stdout;
      const source = parseFrontMatter(splitFrontMatter(content).lines ?? []).data["source"];
      if (typeof source === "string" && source) {
        map.set(source, `${fmtId(Number.parseInt(m[1]!, 10))} (pending on ${ref.replace(/^origin\//, "")})`);
      }
    }
  }
  return map;
}

/** Everything already adopted: merged ADRs win over pending proposals. */
function adoptedSources(store: Store): Map<string, string> {
  return new Map([...pendingSources(store), ...importedSources(loadAdrs(store.adrDir))]);
}

export function cmdImport(args: Args): number {
  const { pack, source, label } = loadPack(args);
  if (args.list) return listPack(args, pack, label, source);
  const store = resolveStore(args);
  if (args.check) return checkPack(args, store, pack, label, source);

  if (args.noWorktree && store.mode === "shared-cache") {
    throw new AdrError("--no-worktree would write into adrctl's private cache of the ADR repository; leave it out");
  }
  sync(store, { force: true });
  const already = adoptedSources(store);
  const chosen = selectItems(pack, splitCsv(args.select));
  const skipped = chosen
    .filter((i) => already.has(packKey(pack, i)))
    .map((i) => ({ title: i.title, source: packKey(pack, i), existing: already.get(packKey(pack, i))! }));
  const todo = chosen.filter((i) => !already.has(packKey(pack, i)));

  // Number the new ADRs up front so links between pack entries can be translated.
  const first = todo.length ? nextNumber(store) : 0;
  const numbers = new Map<JsonAdr, number>(todo.map((item, i) => [item, first + i]));
  const date = today();
  const planned = todo.map((item) => {
    const number = numbers.get(item)!;
    const related = (item.links ?? [])
      .map((l) => pack.items.find((x) => x.number === l.target))
      .map((t) => (t ? (numbers.get(t) ?? refNumber(already.get(packKey(pack, t)))) : null))
      .filter((n): n is number => n !== null)
      .map(fmtId);
    const content = renderImported(item, {
      number,
      date,
      source: packKey(pack, item),
      sourcePack: pack.name,
      sourceHash: itemHash(item),
      related,
      label,
    });
    return { item, number, name: `${pad4(number)}-${slugify(item.title)}.md`, content };
  });

  if (args.dryRun) {
    const data = { pack: { name: pack.name, version: pack.version, origin: source.origin, commit: source.commit }, would_import: planned.map((p) => ({ id: fmtId(p.number), file: p.name, title: p.item.title, content: p.content })), skipped };
    emit(args, data, () => {
      for (const p of planned) {
        out(`<!-- would create ${store.dir}/${p.name} -->`);
        out(p.content);
      }
      for (const s of skipped) out(`<!-- already imported as ${s.existing}: ${s.title} -->`);
    });
    return 0;
  }

  if (!planned.length) {
    emit(args, { pack: { name: pack.name, version: pack.version }, imported: [], skipped }, () => {
      out(`Nothing to import from ${label}: every selected entry is already imported.`);
      for (const s of skipped) out(`  ${s.existing}  ${s.title}`);
    });
    return 0;
  }

  let work = store.root;
  let branch: string | null = null;
  if (store.shared && !args.noWorktree) ({ work, branch } = makeFreshWorktree(store, `import-${slugify(pack.name, 30)}`));
  try {
    const adrDir = path.join(work, store.dir);
    const imported = planned.map((p) => {
      const file = path.join(adrDir, p.name);
      if (exists(file)) throw new AdrError(`${file} already exists`);
      writeText(file, p.content);
      return { id: fmtId(p.number), file, title: p.item.title, source: packKey(pack, p.item) };
    });
    const data = {
      pack: { name: pack.name, version: pack.version, origin: source.origin, commit: source.commit },
      mode: store.mode,
      worktree: work,
      branch,
      imported,
      skipped,
      next: branch
        ? `Review and complete the proposals, then run: adrctl -C "${work}" submit`
        : "Review and complete the proposals, then commit them.",
    };
    emit(args, data, () => {
      out(`Imported ${imported.length} ADR(s) from ${label} as proposals:`);
      for (const i of imported) out(`  ${i.id}  ${i.title}`);
      for (const s of skipped) out(`  skipped (already ${s.existing}): ${s.title}`);
      if (branch) out(`Worktree: ${work} (branch ${branch})`);
      out(data.next);
    });
    return 0;
  } catch (err) {
    if (branch) removeWorktree(store, branch, work, true);
    throw err;
  }
}

function listPack(args: Args, pack: Pack, label: string, source: PackSource): number {
  let imported = new Map<string, string>();
  try {
    const store = resolveStore(args);
    sync(store);
    if (isDir(store.adrDir)) imported = adoptedSources(store);
  } catch (err) {
    if (!(err instanceof AdrError)) throw err; // no ADR repository configured: list the pack alone
  }
  const entries = pack.items.map((i) => ({
    number: i.number,
    title: i.title,
    source: packKey(pack, i),
    tags: i.tags ?? [],
    options: (i.considered_options ?? []).map((o) => o.name),
    imported_as: imported.get(packKey(pack, i)) ?? null,
  }));
  emit(args, { pack: { name: pack.name, version: pack.version, origin: source.origin, commit: source.commit }, entries }, () => {
    out(`${label} (${entries.length} entries, from ${source.origin})`);
    for (const e of entries) {
      out(`  ${String(e.number).padStart(3)}  ${e.title}${e.imported_as ? `  [imported as ${e.imported_as}]` : ""}`);
      out(`       ${e.source}`);
    }
  });
  return 0;
}

/** Compare ADRs imported from this pack with the pack's current content. Exit 1 on drift. */
function checkPack(args: Args, store: Store, pack: Pack, label: string, source: PackSource): number {
  const adrs = requireAdrs(store);
  const byKey = new Map(pack.items.map((i) => [packKey(pack, i), i]));
  const fromPack = adrs.filter((a) => String(a.meta["source-pack"] ?? "") === pack.name || byKey.has(String(a.meta["source"] ?? "")));
  const results = fromPack.map((a) => {
    const key = String(a.meta["source"] ?? "");
    const item = byKey.get(key);
    const state = !item ? "removed" : String(a.meta["source-hash"] ?? "") === itemHash(item) ? "current" : "changed";
    return { id: a.id, title: a.title, status: a.status, source: key, state };
  });
  const importedKeys = new Set(fromPack.map((a) => String(a.meta["source"] ?? "")));
  const available = pack.items.filter((i) => !importedKeys.has(packKey(pack, i))).map((i) => ({ title: i.title, source: packKey(pack, i) }));
  const drift = results.filter((r) => r.state !== "current");
  emit(args, { pack: { name: pack.name, version: pack.version, origin: source.origin, commit: source.commit }, results, available }, () => {
    out(`ADRs imported from ${label}:`);
    if (!results.length) out("  none");
    for (const r of results) out(`  ${r.id}  ${r.state.padEnd(8)} ${r.status.padEnd(10)} ${r.title}`);
    if (available.length) out(`Not imported (${available.length}): ${available.map((a) => a.title).join("; ")}`);
    if (drift.length) {
      out("");
      out("The pack has changed since these were imported. For a proposal that is still undecided, compare it with");
      out("`adrctl import <source> --select <entry> --dry-run` and update it. For an accepted decision, decide");
      out("whether the change warrants a superseding ADR; accepted ADRs are not rewritten.");
    }
  });
  return drift.length ? 1 : 0;
}

// ---------------------------------------------------------------------------
// detect
// ---------------------------------------------------------------------------

type Format = "madr" | "nygard" | "madr-2-bullets" | "unknown";

function detectFormat(text: string): Format {
  if (/^---\r?\n[\s\S]*?^status\s*:/m.test(text)) return "madr";
  if (/^## Status\b/m.test(text)) return "nygard";
  if (/^\s*[-*] Status:/im.test(text)) return "madr-2-bullets";
  return "unknown";
}

interface DirInfo {
  dir: string;
  adrs: number;
  naming: "NNNN-title" | "YYYYMMDD-title" | "ADR-NNN-title" | "mixed" | "none";
  format: Format;
}

function scanDir(root: string, dir: string): DirInfo | null {
  const abs = path.join(root, dir);
  if (!isDir(abs)) return null;
  const names = listMarkdown(abs);
  const kinds = {
    "NNNN-title": names.filter((n) => /^\d{4}-.+\.md$/.test(n)),
    "YYYYMMDD-title": names.filter((n) => /^\d{8}-.+\.md$/.test(n)),
    "ADR-NNN-title": names.filter((n) => /^ADR-\d+-.+\.md$/i.test(n)),
  };
  const used = (Object.keys(kinds) as (keyof typeof kinds)[]).filter((k) => kinds[k].length);
  const adrFiles = used.flatMap((k) => kinds[k]);
  if (!adrFiles.length) return { dir, adrs: 0, naming: "none", format: "unknown" };
  return {
    dir,
    adrs: adrFiles.length,
    naming: used.length === 1 ? used[0]! : "mixed",
    format: detectFormat(readText(path.join(abs, adrFiles[0]!))),
  };
}

/** Report which ADR tooling and conventions a repository already uses. */
export function cmdDetect(args: Args): number {
  const cwd = resolvePath(args.chdir ?? process.cwd());
  const root = gitToplevel(cwd) ?? cwd;
  const markers: { tool: string; file: string; dir: string | null }[] = [];
  const configured = path.join(root, ".adr.json");
  if (isFile(configured)) {
    let dir: string | null = null;
    let repo: string | null = null;
    try {
      const cfg = JSON.parse(readText(configured)) as Record<string, unknown>;
      dir = typeof cfg["dir"] === "string" ? cfg["dir"] : null;
      repo = typeof cfg["repo"] === "string" ? cfg["repo"] : null;
    } catch {
      // reported by every other command; detection just notes the file
    }
    markers.push({ tool: repo ? `adrctl (shared repository ${repo})` : "adrctl", file: ".adr.json", dir });
  }
  if (isFile(path.join(root, ".adr-dir"))) markers.push({ tool: "adr-tools or adrs", file: ".adr-dir", dir: toolDir(root) });
  if (isFile(path.join(root, "adrs.toml"))) markers.push({ tool: "adrs", file: "adrs.toml", dir: toolDir(root) });
  const log4brains = path.join(root, ".log4brains.yml");
  if (isFile(log4brains)) {
    const m = /^\s*adrFolder:\s*["']?([^"'\r\n#]+)/m.exec(readText(log4brains));
    markers.push({ tool: "log4brains", file: ".log4brains.yml", dir: m ? m[1]!.trim().replace(/^\.\//, "") : null });
  }
  for (const f of ["docs/adr/.adr-kit.json", "doc/adr/.adr-kit.json"]) {
    if (isFile(path.join(root, f))) markers.push({ tool: "adr-kit", file: f, dir: path.posix.dirname(f) });
  }
  const dirs = [...new Set([...markers.map((m) => m.dir).filter((d): d is string => !!d), ...FALLBACK_DIRS])];
  const directories = dirs.map((d) => scanDir(root, d)).filter((d): d is DirInfo => d !== null);
  const withAdrs = directories.filter((d) => d.adrs > 0);

  let tool = "none";
  if (markers.some((m) => m.file === ".adr.json")) tool = "adrctl";
  else if (markers.some((m) => m.tool === "adrs")) tool = "adrs";
  else if (markers.some((m) => m.tool === "log4brains")) tool = "log4brains";
  else if (markers.some((m) => m.tool === "adr-kit")) tool = "adr-kit";
  else if (markers.some((m) => m.file === ".adr-dir")) tool = "adr-tools";
  else if (withAdrs.some((d) => d.format === "madr")) tool = "madr";
  else if (withAdrs.some((d) => d.format === "nygard")) tool = "adr-tools";
  else if (withAdrs.length) tool = "unknown";
  const data = { root, tool, markers, directories };
  emit(args, data, () => {
    out(`ADR tooling in ${root}: ${tool}`);
    for (const m of markers) out(`  ${m.file.padEnd(24)} ${m.tool}${m.dir ? ` (dir ${m.dir})` : ""}`);
    for (const d of directories) out(`  ${d.dir.padEnd(24)} ${d.adrs} ADR file(s), ${d.naming}, ${d.format}`);
    if (!markers.length && !withAdrs.length) out("  no ADRs or ADR tooling found");
  });
  return 0;
}
