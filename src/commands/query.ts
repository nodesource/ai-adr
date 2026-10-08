// Read-only commands: where, sync, list, show, search, relevant, pending.

import * as path from "node:path";
import { FILENAME_RE, findAdr, loadAdrs, parseAdr, type Adr, type AdrSummary } from "../adr.ts";
import { emit, type Args } from "../args.ts";
import { pathMatches, repoMatches } from "../glob.ts";
import { scoreAdr, tokens } from "../search.ts";
import {
  branchDiffNames,
  branchMerged,
  cacheHome,
  requireAdrs,
  resolveStore,
  sync,
  userConfigPath,
} from "../store.ts";
import {
  AdrError,
  baseName,
  fmtId,
  git,
  gitOk,
  hasCommand,
  isDir,
  isWithin,
  lines,
  out,
  readText,
  resolvePath,
  run,
  splitCsv,
  splitZ,
} from "../util.ts";

export function cmdWhere(args: Args): number {
  const store = resolveStore(args);
  const info: Record<string, unknown> = {
    ...store.describe(),
    worktrees: store.worktreeRoot(),
    cache: cacheHome(),
    user_config: userConfigPath(),
    gh: hasCommand("gh"),
  };
  let code = 0;
  if (args.check) {
    let error: string | null = null;
    try {
      sync(store, { force: true, strict: true });
    } catch (err) {
      if (!(err instanceof AdrError)) throw err;
      error = err.message;
      code = 1;
    }
    info["adr_count"] = loadAdrs(store.adrDir).length;
    info["adr_dir_exists"] = isDir(store.adrDir);
    info["remote_ok"] = store.shared ? error === null && store.hasRemote() : null;
    info["error"] = error;
  }
  emit(args, info, () => {
    for (const [k, v] of Object.entries(info)) out(`${k.padEnd(16)} ${String(v)}`);
  });
  return code;
}

export function cmdSync(args: Args): number {
  const store = resolveStore(args);
  sync(store, { force: true });
  const adrs = loadAdrs(store.adrDir);
  emit(args, { root: store.root, adr_dir: store.adrDir, count: adrs.length }, () =>
    out(`${adrs.length} ADRs at ${store.adrDir}`),
  );
  return 0;
}

function statusFilter(adrs: Adr[], statuses: string[] | undefined): Adr[] {
  const wanted = new Set(splitCsv(statuses).map((s) => s.toLowerCase()));
  return wanted.size ? adrs.filter((a) => wanted.has(a.status)) : adrs;
}

export function cmdList(args: Args): number {
  const store = resolveStore(args);
  let adrs = statusFilter(requireAdrs(store), args.status);
  const tags = new Set(splitCsv(args.tag).map((t) => t.toLowerCase()));
  if (tags.size) adrs = adrs.filter((a) => a.lst("tags").some((t) => tags.has(t.toLowerCase())));
  emit(
    args,
    adrs.map((a) => a.summary()),
    () => {
      if (adrs.length === 0) out("no matching ADRs");
      for (const a of adrs) {
        const supBy = a.refs("superseded-by");
        const extra = supBy.length ? `  -> superseded by ${supBy.map(fmtId).join(", ")}` : "";
        const tagText = a.lst("tags").length ? `  [${a.lst("tags").join(", ")}]` : "";
        out(`${a.id}  ${a.status.padEnd(10)}  ${a.title}${tagText}${extra}`);
      }
    },
  );
  return 0;
}

export function cmdShow(args: Args): number {
  const store = resolveStore(args);
  const adrs = requireAdrs(store);
  const items = (args.ids ?? []).map((ident) => {
    const a = findAdr(adrs, ident);
    return { ...a.summary(), content: readText(a.path) };
  });
  emit(args, items, () => {
    for (const item of items) {
      out(`<!-- ${item.id}: ${item.path} -->`);
      out(item.content.trimEnd());
      out();
    }
  });
  return 0;
}

export function cmdSearch(args: Args): number {
  const store = resolveStore(args);
  const adrs = statusFilter(requireAdrs(store), args.status);
  const query = (args.query ?? []).join(" ");
  const toks = tokens(query);
  if (toks.length === 0) throw new AdrError("search needs at least one meaningful word");
  const results: (AdrSummary & { score: number; snippet: string })[] = [];
  for (const a of adrs) {
    const { score, snippet } = scoreAdr(a, toks, query.toLowerCase());
    if (score > 0) results.push({ ...a.summary(), score: Math.round(score * 10) / 10, snippet });
  }
  results.sort((x, y) => y.score - x.score || x.number - y.number);
  const top = results.slice(0, args.limit ?? 10);
  emit(args, top, () => {
    if (top.length === 0) out(`no ADRs match '${query}'`);
    for (const r of top) {
      out(`${r.id}  ${r.status.padEnd(10)}  ${r.title}  (score ${r.score})`);
      if (r.snippet) out(`    ${r.snippet}`);
    }
  });
  return 0;
}

/**
 * Files changed since `baseArg` (committed, uncommitted and untracked), relative to the
 * code root. -z avoids C-quoted non-ASCII names, --no-renames reports both sides of a
 * move, and --relative keeps committed paths consistent with untracked ones when the
 * code root is below the git toplevel (a nested .adr.json in a monorepo).
 */
function changedFiles(codeRoot: string, baseArg: string): string[] {
  let base = baseArg;
  if (base === "auto") {
    base = ["origin/HEAD", "origin/main", "origin/master", "main", "master"].find((cand) =>
      gitOk(["rev-parse", "--verify", "--quiet", cand], codeRoot),
    ) ?? "";
    if (!base) throw new AdrError("cannot determine a base branch; pass --diff <base>");
  }
  const diff = (extra: string[], check: boolean): string[] =>
    splitZ(run(["git", "diff", "--name-only", "--relative", "--no-renames", "-z", ...extra], { cwd: codeRoot, check }).stdout);
  const files = new Set<string>([
    ...diff([`${base}...HEAD`], true),
    ...diff(["HEAD"], false),
    ...splitZ(run(["git", "ls-files", "--others", "--exclude-standard", "-z"], { cwd: codeRoot, check: false }).stdout),
  ]);
  return [...files].filter((f) => f.trim()).sort();
}

type Tier = "path" | "scoped" | "repo" | "global";

/** The tier an ADR applies at, with matched files, or null when it does not apply. */
export function classify(adr: Adr, project: string, files: readonly string[]): { tier: Tier; matched: string[] } | null {
  const matching = adr.repos.filter((p) => repoMatches(p, project));
  if (matching.length === 0) return null;
  const repoSpecific = matching.some((p) => p.trim() !== "*" && p.trim() !== "**");
  if (adr.paths.length) {
    if (files.length === 0) return { tier: "scoped", matched: [] };
    const matched = files.filter((f) => adr.paths.some((p) => pathMatches(p, f)));
    return matched.length ? { tier: "path", matched } : null;
  }
  return { tier: repoSpecific ? "repo" : "global", matched: [] };
}

const TIER_RANK: Record<Tier, number> = { path: 0, scoped: 1, repo: 2, global: 3 };
const WHY: Record<Tier, string> = {
  path: "governs files in this change",
  scoped: "governs specific paths in this repo",
  repo: "applies to this whole repository",
  global: "applies to all repositories",
};

export function cmdRelevant(args: Args): number {
  const store = resolveStore(args);
  const adrs = requireAdrs(store);
  const project = args.project || store.project;
  let files = (args.files ?? []).map((raw) => {
    let f = raw.split("\\").join("/");
    if (path.isAbsolute(raw) && isWithin(raw, store.codeRoot)) {
      f = path.relative(store.codeRoot, resolvePath(raw)).split(path.sep).join("/");
    }
    return f.startsWith("./") ? f.slice(2) : f;
  });
  if (args.diff) files = [...new Set([...files, ...changedFiles(store.codeRoot, args.diff)])].sort();
  const statuses = new Set(["accepted", ...(args.includeProposed ? ["proposed"] : [])]);
  const results: (AdrSummary & { tier: Tier; matched_files: string[] })[] = [];
  for (const a of adrs) {
    if (!statuses.has(a.status)) continue;
    const hit = classify(a, project, files);
    if (!hit || (hit.tier === "global" && args.noGlobal)) continue;
    results.push({ ...a.summary(), tier: hit.tier, matched_files: hit.matched });
  }
  results.sort(
    (x, y) => TIER_RANK[x.tier] - TIER_RANK[y.tier] || y.matched_files.length - x.matched_files.length || x.number - y.number,
  );
  const payload = { project, files, adr_dir: store.adrDir, results };

  if (args.json || args.format === "json") {
    out(JSON.stringify(payload, null, 2));
  } else if (args.format === "markdown") {
    out("### Architecture decisions relevant to this change\n");
    if (results.length === 0) {
      out("No accepted ADRs govern the changed files.");
      return 0;
    }
    out("| ADR | Title | Status | Why |");
    out("| --- | --- | --- | --- |");
    for (const r of results) {
      let reason = WHY[r.tier];
      if (r.matched_files.length) {
        reason += ": " + r.matched_files.slice(0, 3).map((f) => `\`${f}\``).join(", ");
        if (r.matched_files.length > 3) reason += ` +${r.matched_files.length - 3} more`;
      }
      out(`| ${r.id} | ${r.title.split("|").join("\\|")} | ${r.status} | ${reason} |`);
    }
  } else {
    out(`ADRs relevant to ${project} (${files.length ? `${files.length} file(s)` : "whole repository"}):`);
    if (results.length === 0) out("  none");
    for (const r of results) {
      out(`  ${r.id}  ${r.status.padEnd(9)} ${r.title}  -- ${WHY[r.tier]}`);
      if (r.matched_files.length) {
        const more = r.matched_files.length > 5 ? ` (+${r.matched_files.length - 5} more)` : "";
        out(`      matched: ${r.matched_files.slice(0, 5).join(", ")}${more}`);
      } else if (r.tier === "scoped") {
        out(`      paths: ${r.paths.join(", ")}`);
      }
    }
  }
  return 0;
}

/** List in-flight proposals: unmerged adr/* branches on the remote. */
export function cmdPending(args: Args): number {
  const store = resolveStore(args);
  if (store.shared) sync(store, { force: true });
  else if (!store.offline) run(["git", "fetch", "--prune", "--quiet", "origin"], { cwd: store.root, check: false });
  if (!store.hasRemote()) throw new AdrError("pending needs a remote 'origin' for the ADR repository");
  const refs = git(
    ["for-each-ref", "--format=%(refname:short)|%(committerdate:short)|%(authorname)", "refs/remotes/origin/adr/"],
    store.root,
    false,
  );
  const pending: (AdrSummary & { branch: string; updated: string; author: string })[] = [];
  for (const line of lines(refs)) {
    const [ref = "", date = "", author = ""] = line.split("|");
    if (!ref) continue;
    const files = branchDiffNames(store, ref);
    if (files.length === 0 || branchMerged(store, ref, files)) continue; // merged, incl. squash/rebase
    const branch = ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
    for (const name of files) {
      const m = FILENAME_RE.exec(baseName(name));
      if (!m) continue;
      const content = run(["git", "show", store.treePath(ref, name)], { cwd: store.root, check: false }).stdout;
      if (!content) continue;
      const a = parseAdr(content, name, Number.parseInt(m[1]!, 10), m[2]!);
      pending.push({ ...a.summary(), branch, updated: date, author });
    }
  }
  emit(args, pending, () => {
    if (pending.length === 0) out("no pending ADR proposals");
    for (const r of pending) out(`${r.id}  ${r.status.padEnd(10)}  ${r.title}  [${r.branch}, ${r.author}, ${r.updated}]`);
  });
  return 0;
}
