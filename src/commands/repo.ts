// Repository-level commands: validate, index, cleanup, connect, init.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_NAME, DEFAULT_BRANCH, DEFAULT_DIR, INDEX_END, INDEX_START, loadAdrs, type Adr } from "../adr.ts";
import { emit, type Args } from "../args.ts";
import { branchMerged, isClean, listWorktrees, removeWorktree, requireAdrs, resolveStore, sync } from "../store.ts";
import { validateAdrs } from "../validate.ts";
import {
  AdrError,
  baseName,
  exists,
  fmtId,
  git,
  gitOk,
  gitToplevel,
  isDir,
  isFile,
  isWithin,
  out,
  readText,
  replaceAllLiteral,
  resolvePath,
  run,
  today,
  walkFiles,
  writeText,
} from "../util.ts";

export function cmdValidate(args: Args): number {
  const store = resolveStore(args);
  const adrs = requireAdrs(store);
  let only: Set<string> | null = null;
  if (args.files?.length) {
    // Every named file must be an ADR in the store; a typo must not pass as "0 errors".
    const cwd = resolvePath(args.chdir ?? process.cwd());
    const known = new Set(adrs.map((a) => a.filename));
    only = new Set();
    for (const f of args.files) {
      const candidates = [path.resolve(cwd, f), path.resolve(store.root, f)];
      const inside = candidates.find((c) => isWithin(c, store.adrDir) && path.dirname(resolvePath(c)) === resolvePath(store.adrDir));
      if (!inside) throw new AdrError(`${f} is not a file in the ADR directory ${store.adrDir}`);
      const name = baseName(inside);
      if (!known.has(name) && !isFile(inside)) throw new AdrError(`${f} not found in ${store.adrDir}`);
      only.add(name);
    }
  }
  const issues = validateAdrs(adrs, store.adrDir, { strict: args.strict, only, requireDecided: args.requireDecided });
  const errors = issues.filter((i) => i.level === "error").length;
  const payload = { adr_dir: store.adrDir, count: adrs.length, errors, warnings: issues.length - errors, issues };
  emit(args, payload, () => {
    for (const i of issues) out(`${i.level.padEnd(7)} ${i.file}: ${i.message}`);
    const scope = only ? `${only.size} of ${adrs.length} ADRs checked` : `${adrs.length} ADRs checked`;
    out(`${scope}: ${errors} error(s), ${issues.length - errors} warning(s)`);
  });
  return errors ? 1 : 0;
}

/** The index table. `linkPrefix` is the path from the index file's directory to the ADR directory. */
export function buildIndex(adrs: readonly Adr[], linkPrefix = ""): string {
  const link = (a: Adr): string => (linkPrefix ? `${linkPrefix}/${a.filename}` : a.filename);
  const rows = ["| ADR | Title | Status | Date | Tags |", "| --- | --- | --- | --- | --- |"];
  for (const a of adrs) {
    let status = a.status || "?";
    const supBy = a.refs("superseded-by");
    if (supBy.length) {
      const links = supBy.map((n) => {
        const o = adrs.find((x) => x.number === n);
        return o ? `[${fmtId(n)}](${link(o)})` : fmtId(n);
      });
      status += ` by ${links.join(", ")}`;
    }
    const title = replaceAllLiteral(a.title, "|", "\\|");
    const date = typeof a.meta["date"] === "string" ? a.meta["date"] : "";
    rows.push(`| [${a.id}](${link(a)}) | ${title} | ${status} | ${date} | ${a.lst("tags").join(", ")} |`);
  }
  return rows.join("\n");
}

function countOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

export function cmdIndex(args: Args): number {
  const store = resolveStore(args);
  if (store.mode === "shared-cache") {
    throw new AdrError(
      "index writes into the ADR repository; run it in a checkout or worktree of it (-C <path>). " +
        "CI regenerates the index after merges.",
    );
  }
  const adrs = requireAdrs(store);
  let target = args.output ?? path.join(store.adrDir, "README.md");
  if (!path.isAbsolute(target)) target = path.resolve(resolvePath(args.chdir ?? process.cwd()), target);
  const rel = path.relative(path.dirname(target), store.adrDir).split(path.sep).join("/");
  const block = `${INDEX_START}\n${buildIndex(adrs, rel)}\n${INDEX_END}`;
  const original = isFile(target) ? readText(target) : "";
  const starts = countOf(original, INDEX_START);
  const ends = countOf(original, INDEX_END);
  let updated: string;
  if (starts === 1 && ends === 1 && original.indexOf(INDEX_START) < original.indexOf(INDEX_END)) {
    const start = original.indexOf(INDEX_START);
    const end = original.indexOf(INDEX_END);
    updated = original.slice(0, start) + block + original.slice(end + INDEX_END.length);
  } else if (starts === 0 && ends === 0) {
    updated = original ? original.replace(/\n+$/, "") + "\n\n## Index\n\n" + block + "\n" : `# Architecture Decision Records\n\n${block}\n`;
  } else {
    // Never guess where the generated block ends: that could delete hand-written text.
    throw new AdrError(
      `${target} has ${starts} '${INDEX_START}' and ${ends} '${INDEX_END}' marker(s); ` +
        "restore exactly one pair (start before end) and run `adrctl index` again",
    );
  }
  const norm = (s: string): string => replaceAllLiteral(s, "\r\n", "\n");
  if (norm(updated) === norm(original)) {
    emit(args, { file: target, changed: false }, () => out(`${target} is up to date`));
    return 0;
  }
  if (args.check) {
    emit(args, { file: target, changed: true }, () => out(`${target} is out of date; run \`adrctl index\``));
    return 1;
  }
  writeText(target, updated, original || null);
  emit(args, { file: target, changed: true }, () => out(`wrote ${target}`));
  return 0;
}

/** Remove adrctl worktrees whose branches are safely merged into main. */
export function cmdCleanup(args: Args): number {
  const store = resolveStore(args);
  if (!store.shared) throw new AdrError("cleanup works from a code repository connected to a shared ADR repo");
  sync(store, { force: true });
  const dryRun = args.dryRun ?? false;
  const removed: { worktree: string; branch: string }[] = [];
  const kept: { worktree: string; branch: string; reason: string }[] = [];
  for (const { worktree: wt, branch } of listWorktrees(store)) {
    const wasPushed = Boolean(git(["config", "--get", `branch.${branch}.remote`], store.root, false));
    const remoteExists = gitOk(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], store.root);
    const unpushed =
      remoteExists && !["", "0"].includes(git(["rev-list", "--count", `refs/remotes/origin/${branch}..${branch}`], store.root, false));
    // Only remove work that is safely on main. Never-pushed branches are work in
    // progress, and a closed-but-unmerged PR may still be wanted, so both are kept.
    let reason: string | null = null;
    if (!isDir(wt) || !isClean(wt)) reason = "has uncommitted changes";
    else if (!branch) reason = "detached HEAD";
    else if (!wasPushed) reason = "not pushed yet";
    else if (unpushed) reason = "has commits that were never pushed";
    else if (!branchMerged(store, branch)) {
      reason = remoteExists ? "not merged yet" : "remote branch deleted without merging; remove it by hand if abandoned";
    }
    if (reason === null && !dryRun) {
      const result = removeWorktree(store, branch, wt, false);
      if (!result.ok) reason = `could not remove: ${result.error}`;
    }
    if (reason === null) removed.push({ worktree: wt, branch });
    else kept.push({ worktree: wt, branch, reason });
  }
  if (!dryRun) git(["worktree", "prune"], store.root, false);
  emit(args, { removed, kept, dry_run: dryRun }, () => {
    const verb = dryRun ? "would remove" : "removed";
    for (const r of removed) out(`${verb} ${r.worktree} (${r.branch})`);
    for (const k of kept) out(`kept    ${k.worktree} (${k.branch}): ${k.reason}`);
    if (!removed.length && !kept.length) out("no adrctl worktrees");
  });
  return 0;
}

/** The remote's default branch (e.g. main or master), or null if it cannot be reached. */
function remoteDefaultBranch(url: string, cwd: string): string | null {
  const proc = run(["git", "ls-remote", "--symref", url, "HEAD"], { cwd, check: false });
  if (proc.status !== 0) return null;
  const m = /^ref:\s+refs\/heads\/(\S+)\s+HEAD/m.exec(proc.stdout);
  return m ? m[1]! : DEFAULT_BRANCH;
}

export function cmdConnect(args: Args): number {
  const cwd = resolvePath(args.chdir ?? process.cwd());
  const root = gitToplevel(cwd) ?? cwd;
  const target = path.join(root, CONFIG_NAME);
  if (exists(target) && !args.force) throw new AdrError(`${target} already exists (use --force to overwrite)`);
  const url = args.repoUrl ?? "";
  const detected = args.branch ? null : remoteDefaultBranch(url, root);
  const data: Record<string, string> = { repo: url, branch: args.branch || detected || DEFAULT_BRANCH, dir: args.dir || DEFAULT_DIR };
  if (args.project) data["project"] = args.project;
  writeText(target, JSON.stringify(data, null, 2) + "\n");
  let status: string;
  let ok = false;
  try {
    // Check this exact repository, whatever user config or ADRCTL_* would otherwise select.
    const store = resolveStore({ ...args, chdir: root, repo: url, path: undefined, branch: data["branch"] });
    sync(store, { force: true, strict: true });
    status = `connected: ${loadAdrs(store.adrDir).length} ADRs found in ${url} (branch ${data["branch"]})`;
    ok = true;
  } catch (err) {
    if (!(err instanceof AdrError)) throw err;
    status = `wrote ${target}, but the ADR repository could not be reached: ${err.message}`;
  }
  emit(args, { config: target, ...data, connected: ok, status }, () => out(status));
  return ok ? 0 : 1;
}

/** First existing path among candidates relative to this module (bundle or sources). */
function locateAsset(...candidates: string[]): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const c of candidates) {
    const p = path.resolve(here, c);
    if (exists(p)) return p;
  }
  return null;
}

export function cmdInit(args: Args): number {
  const base = resolvePath(args.chdir ?? process.cwd());
  const dest = resolvePath(path.resolve(base, args.target ?? "."));
  // Bundle: plugins/adr/scripts/adrctl.mjs. Sources: src/commands/repo.ts.
  const template = locateAsset("../templates/adr-repo", "../../plugins/adr/templates/adr-repo");
  const self = locateAsset("adrctl.mjs", "../../plugins/adr/scripts/adrctl.mjs");
  if (!template || !isDir(template)) throw new AdrError("repository template (templates/adr-repo) not found next to adrctl");
  const adrDir = args.dir || DEFAULT_DIR;
  const created: string[] = [];
  const skipped: string[] = [];
  for (const rel0 of walkFiles(template)) {
    const rel = rel0.replace(/^decisions\//, `${adrDir}/`);
    const dst = path.join(dest, rel);
    if (exists(dst) && !args.force) {
      skipped.push(rel);
      continue;
    }
    const text = replaceAllLiteral(replaceAllLiteral(readText(path.join(template, rel0)), "{{date}}", today()), "{{dir}}", adrDir);
    writeText(dst, text);
    created.push(rel);
  }
  const tool = path.join(dest, "tools", "adrctl.mjs");
  if (self && (!exists(tool) || args.force)) {
    fs.mkdirSync(path.dirname(tool), { recursive: true });
    fs.copyFileSync(self, tool);
    created.push("tools/adrctl.mjs");
  }
  const cfg = path.join(dest, CONFIG_NAME);
  if (!exists(cfg) || args.force) {
    writeText(cfg, JSON.stringify({ dir: adrDir }, null, 2) + "\n");
    created.push(CONFIG_NAME);
  }
  if (!exists(path.join(dest, ".git"))) {
    fs.mkdirSync(dest, { recursive: true });
    git(["init", "--quiet", "-b", DEFAULT_BRANCH], dest);
    created.push(".git (git init)");
  }
  emit(args, { path: dest, created, skipped }, () => {
    out(`ADR repository scaffolded at ${dest}`);
    for (const c of created) out(`  + ${c}`);
    for (const s of skipped) out(`  = ${s} (exists, kept)`);
    out("Next: review the files, commit, create the remote (e.g. `gh repo create`), push, and protect the main branch.");
  });
  return 0;
}
