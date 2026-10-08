// Configuration resolution and the ADR store: where the ADRs live, keeping the cached
// clone fresh, number allocation, and proposal worktrees.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  CLAIM_BRANCH_RE,
  CONFIG_NAME,
  DEFAULT_BRANCH,
  DEFAULT_DIR,
  FALLBACK_DIRS,
  LOCAL_DEFAULT_DIR,
  loadAdrs,
  numbersInNames,
  type Adr,
} from "./adr.ts";
import type { Args } from "./args.ts";
import {
  AdrError,
  expandUser,
  exists,
  git,
  gitOk,
  gitToplevel,
  isDir,
  isFile,
  isWithin,
  lines,
  listMarkdown,
  log,
  readText,
  renameWithRetry,
  resolvePath,
  rstripChars,
  run,
  samePath,
  splitZ,
  today,
  withLock,
} from "./util.ts";

export type StoreMode = "local" | "shared-cache" | "shared-path";

/** Commits adrctl makes on the user's behalf (only `git stash` of stray cache edits). */
const TOOL_IDENTITY = ["-c", "user.name=adrctl", "-c", "user.email=adrctl@localhost"];

export function cacheHome(): string {
  const env = process.env["ADRCTL_CACHE"];
  if (env) return path.resolve(expandUser(env));
  const base =
    process.platform === "win32"
      ? process.env["LOCALAPPDATA"] || path.join(os.homedir(), "AppData", "Local")
      : process.env["XDG_CACHE_HOME"] || path.join(os.homedir(), ".cache");
  return path.join(base, "adrctl");
}

export function userConfigPath(): string {
  const env = process.env["ADRCTL_CONFIG"];
  if (env) return path.resolve(expandUser(env));
  const base =
    process.platform === "win32"
      ? process.env["APPDATA"] || path.join(os.homedir(), "AppData", "Roaming")
      : process.env["XDG_CONFIG_HOME"] || path.join(os.homedir(), ".config");
  return path.join(base, "adrctl", "config.json");
}

export function loadJson(p: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(readText(p));
  } catch (err) {
    throw new AdrError(`cannot read ${p}: ${(err as Error).message}`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new AdrError(`${p} must contain a JSON object`);
  }
  return data as Record<string, unknown>;
}

function findConfig(start: string, stop: string | null): string | null {
  let cur = start;
  for (;;) {
    const cand = path.join(cur, CONFIG_NAME);
    if (isFile(cand)) return cand;
    const parent = path.dirname(cur);
    if ((stop !== null && samePath(cur, stop)) || parent === cur) return null;
    cur = parent;
  }
}

export function repoSlug(url: string): string {
  let name = rstripChars(url, "/\\").split(/[/:\\]/).pop() ?? "";
  name = name.replace(/\.git$/, "") || "adrs";
  name = name.replace(/[^A-Za-z0-9._-]+/g, "_");
  // Same scheme as the original Python adrctl, so existing caches stay valid.
  return `${name}-${createHash("sha1").update(url, "utf8").digest("hex").slice(0, 8)}`;
}

export function looksLikeUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//.test(value) || /^[\w.-]+@[\w.-]+:/.test(value);
}

function detectProject(codeRoot: string): string {
  const url = git(["remote", "get-url", "origin"], codeRoot, false);
  if (url) {
    const name = (rstripChars(url, "/").split(/[/:\\]/).pop() ?? "").replace(/\.git$/, "");
    if (name) return name;
  }
  return path.basename(codeRoot);
}

/** 'docs\\adr/' -> 'docs/adr'. The dir is used as a git pathspec and in tree paths. */
export function normalizeDir(dir: string): string {
  const d = dir.split("\\").join("/").replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  return d || ".";
}

export class Store {
  mode: StoreMode;
  /** Working tree that contains the ADR directory. */
  root: string;
  /** ADR directory inside `root`, '/'-separated (also used as a git pathspec). */
  dir: string;
  branch: string;
  repo: string | null;
  codeRoot: string;
  configFile: string | null;
  offline: boolean;
  refresh: boolean;
  private projectName: string | null;
  private prefix: string | null = null;

  constructor(init: {
    mode: StoreMode;
    root: string;
    dir: string;
    branch: string;
    repo: string | null;
    project: string | null;
    codeRoot: string;
    configFile: string | null;
    offline: boolean;
    refresh: boolean;
  }) {
    this.mode = init.mode;
    this.root = init.root;
    this.dir = normalizeDir(init.dir);
    this.branch = init.branch;
    this.repo = init.repo;
    this.projectName = init.project;
    this.codeRoot = init.codeRoot;
    this.configFile = init.configFile;
    this.offline = init.offline;
    this.refresh = init.refresh;
  }

  /** Name of the code repository, for `repos` matching (detected on first use). */
  get project(): string {
    this.projectName ??= detectProject(this.codeRoot);
    return this.projectName;
  }

  get adrDir(): string {
    return path.join(this.root, this.dir);
  }

  get shared(): boolean {
    return this.mode !== "local";
  }

  get remoteRef(): string {
    return `origin/${this.branch}`;
  }

  /** `root` relative to the git toplevel ("" or "sub/dir/"), for <rev>:<path> lookups. */
  get gitPrefix(): string {
    this.prefix ??= git(["rev-parse", "--show-prefix"], this.root, false);
    return this.prefix;
  }

  /** `<rev>:<path>` for a path relative to `root`. */
  treePath(rev: string, rel: string): string {
    const p = rel === "." ? this.gitPrefix.replace(/\/$/, "") : this.gitPrefix + rel;
    return `${rev}:${p}`;
  }

  worktreeRoot(): string {
    return path.join(cacheHome(), "worktrees", repoSlug(this.repo ?? this.root));
  }

  lockPath(): string {
    return path.join(cacheHome(), "locks", repoSlug(this.repo ?? this.root));
  }

  hasRemote(): boolean {
    return gitOk(["rev-parse", "--verify", "--quiet", this.remoteRef], this.root);
  }

  hasOrigin(): boolean {
    return gitOk(["remote", "get-url", "origin"], this.root);
  }

  describe(): Record<string, unknown> {
    return {
      mode: this.mode,
      root: this.root,
      adr_dir: this.adrDir,
      repo: this.repo,
      branch: this.branch,
      project: this.project,
      code_root: this.codeRoot,
      config_file: this.configFile,
    };
  }
}

const SCALAR_KEYS = ["dir", "branch", "project"] as const;

function nonEmpty(v: unknown): string | undefined {
  return v == null || v === "" ? undefined : String(v);
}

/**
 * Resolve where the ADRs live. Sources, lowest precedence first: user config, the
 * nearest .adr.json, ADRCTL_* variables, command-line flags. The repository location
 * (`repo` or `path`) is taken as a unit from the highest source that names one, so a
 * lower-precedence `path` can never override a higher-precedence `repo`. A .adr.json
 * that names neither means "the ADRs live in this repository".
 */
export function resolveStore(args: Args): Store {
  const cwd = resolvePath(args.chdir ?? process.cwd());
  if (!isDir(cwd)) throw new AdrError(`not a directory: ${cwd}`);
  const toplevel = gitToplevel(cwd);
  const cfg: Record<string, string | undefined> = {};
  let location: { repo?: string; path?: string } = {};

  const apply = (src: Record<string, unknown>, localWhenUnset: boolean): void => {
    for (const key of SCALAR_KEYS) {
      const v = nonEmpty(src[key]);
      if (v !== undefined) cfg[key] = v;
    }
    const repo = nonEmpty(src["repo"]);
    const p = nonEmpty(src["path"]);
    if (repo !== undefined || p !== undefined) location = { repo, path: p };
    else if (localWhenUnset) location = {};
  };

  const ucfg = userConfigPath();
  if (isFile(ucfg)) apply(loadJson(ucfg), false);
  const cfgFile = findConfig(cwd, toplevel);
  if (cfgFile) apply(loadJson(cfgFile), true);
  const env: Record<string, unknown> = {};
  for (const key of ["repo", "path", ...SCALAR_KEYS]) env[key] = process.env[`ADRCTL_${key.toUpperCase()}`];
  apply(env, false);
  apply({ repo: args.repo, path: args.path, dir: args.dir, branch: args.branch, project: args.project }, false);

  if (isWithin(toplevel ?? cwd, cacheHome()) && !(args.repo || args.path)) {
    // adrctl's own clone or one of its proposal worktrees: always operate in place,
    // with the branch/dir the connecting code repo configured (see rememberSettings).
    location = {};
    for (const key of ["branch", "dir"] as const) {
      const remembered = git(["config", "--get", `adrctl.${key}`], toplevel ?? cwd, false);
      if (remembered && !process.env[`ADRCTL_${key.toUpperCase()}`] && !args[key]) cfg[key] = remembered;
    }
  }

  const codeRoot = cfgFile ? resolvePath(path.dirname(cfgFile)) : (toplevel ?? cwd);
  const offline = args.offline || !["", "0", "false"].includes(process.env["ADRCTL_OFFLINE"] ?? "");
  args.offline = offline;
  const common = {
    branch: cfg["branch"] ?? DEFAULT_BRANCH,
    project: cfg["project"] ?? null,
    codeRoot,
    configFile: cfgFile,
    offline,
    refresh: args.refresh,
  };

  let { repo, path: p } = location;
  if (repo && !p && !looksLikeUrl(repo)) {
    const local = path.resolve(codeRoot, expandUser(repo));
    if (exists(path.join(local, ".git"))) p = repo; // a working checkout given as "repo"
    else if (exists(local)) repo = resolvePath(local); // bare repos are cloned like URLs
  }
  if (p) {
    const root = resolvePath(path.resolve(codeRoot, expandUser(p)));
    if (!isDir(root)) throw new AdrError(`ADR repository path does not exist: ${root}`);
    return new Store({ mode: "shared-path", root, dir: cfg["dir"] ?? DEFAULT_DIR, repo: repo ?? null, ...common });
  }
  if (repo) {
    const root = path.join(cacheHome(), "repos", repoSlug(repo));
    return new Store({ mode: "shared-cache", root, dir: cfg["dir"] ?? DEFAULT_DIR, repo, ...common });
  }
  const dir =
    cfg["dir"] ?? toolDir(codeRoot) ?? FALLBACK_DIRS.find((d) => isDir(path.join(codeRoot, d))) ?? LOCAL_DEFAULT_DIR;
  return new Store({ mode: "local", root: codeRoot, dir, repo: null, ...common });
}

/**
 * The ADR directory another tool has configured for this repository: adr-tools' and
 * adrs' `.adr-dir` file, or the top-level `adr_dir` in adrs' `adrs.toml`.
 */
export function toolDir(root: string): string | null {
  const adrDirFile = path.join(root, ".adr-dir");
  if (isFile(adrDirFile)) {
    const d = readText(adrDirFile).split(/\r?\n/)[0]?.trim();
    if (d) return d;
  }
  const toml = path.join(root, "adrs.toml");
  if (isFile(toml)) {
    for (const line of readText(toml).split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break; // only top-level keys
      const m = /^\s*adr_dir\s*=\s*["']([^"']+)["']/.exec(line);
      if (m) return m[1]!;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// keeping the store fresh
// ---------------------------------------------------------------------------

function fetchStamp(root: string): string | null {
  const p = git(["rev-parse", "--git-path", "adrctl-fetched"], root, false);
  if (!p) return null;
  return path.isAbsolute(p) ? p : path.join(root, p);
}

function markFetched(root: string): void {
  const p = fetchStamp(root);
  if (p) fs.writeFileSync(p, new Date().toISOString() + "\n");
}

function fetchedRecently(root: string, maxAgeSeconds: number): boolean {
  const p = fetchStamp(root);
  if (!p) return false;
  try {
    return (Date.now() - fs.statSync(p).mtimeMs) / 1000 < maxAgeSeconds;
  } catch {
    return false;
  }
}

/** `git status` that ignores the user's status.showUntrackedFiles setting. */
export function statusPorcelain(root: string, pathspec?: string): string {
  const args = ["status", "--porcelain", "--untracked-files=all"];
  if (pathspec) args.push("--", pathspec);
  return git(args, root, false);
}

export function isClean(root: string): boolean {
  return statusPorcelain(root) === "";
}

export interface SyncOptions {
  /** Fetch even if the last fetch was recent. */
  force?: boolean;
  /** Throw when the remote cannot be reached, instead of warning and using the cache. */
  strict?: boolean;
}

/** Make sure the store is present and reasonably fresh. */
export function sync(store: Store, opts: SyncOptions = {}): void {
  if (store.mode === "local") return;
  if (store.mode === "shared-cache" && !exists(path.join(store.root, ".git"))) {
    if (store.offline) throw new AdrError(`no cached copy of ${store.repo} yet and --offline was given`);
    withLock(store.lockPath(), () => {
      if (!exists(path.join(store.root, ".git"))) cloneCache(store); // else: another process just did
    });
    return;
  }
  if (store.offline) {
    if (opts.strict) throw new AdrError("cannot check the ADR repository's remote with --offline");
    return;
  }
  const raw = Number.parseInt(process.env["ADRCTL_MAX_AGE"] ?? "300", 10);
  const maxAge = Number.isNaN(raw) ? 300 : raw;
  const force = opts.force || store.refresh;
  if (!force && fetchedRecently(store.root, maxAge)) return;
  withLock(store.lockPath(), () => {
    // Another process may have refreshed while we waited for the lock.
    if (!force && fetchedRecently(store.root, maxAge)) return;
    refresh(store, opts.strict ?? false);
  });
}

/**
 * Clone into a temporary directory and rename it into place, so concurrent readers
 * never see a half-written clone, and a failure never deletes someone else's work.
 */
function cloneCache(store: Store): void {
  fs.mkdirSync(path.dirname(store.root), { recursive: true });
  if (exists(store.root)) fs.rmSync(store.root, { recursive: true, force: true }); // leftover without .git
  const tmp = `${store.root}.tmp-${process.pid}-${Date.now()}`;
  log(`adrctl: cloning ${store.repo} ...`);
  const proc = run(["git", "clone", "--quiet", "--branch", store.branch, store.repo!, tmp], { check: false });
  if (proc.status !== 0) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw new AdrError(
      `could not clone ${store.repo} (branch ${store.branch}): ${proc.stderr.trim()}\n` +
        "Check the URL and branch in .adr.json, and that your git credentials can read it.",
    );
  }
  renameWithRetry(tmp, store.root);
  if (process.platform === "win32") git(["config", "core.longpaths", "true"], store.root, false);
  rememberSettings(store);
  markFetched(store.root);
}

function refresh(store: Store, strict: boolean): void {
  const proc = run(["git", "fetch", "--prune", "--quiet", "origin"], { cwd: store.root, check: false });
  if (proc.status !== 0) {
    const msg = `could not fetch the ADR repository (${proc.stderr.trim()})`;
    if (strict) throw new AdrError(msg);
    log(`adrctl: warning: ${msg}; using the cached copy`);
    return;
  }
  markFetched(store.root);
  if (!store.hasRemote()) return;
  rememberSettings(store);
  if (store.mode === "shared-cache") {
    resetCache(store);
  } else if (
    git(["rev-parse", "--abbrev-ref", "HEAD"], store.root, false) === store.branch &&
    git(["status", "--porcelain", "--untracked-files=no"], store.root, false) === ""
  ) {
    // The user's own checkout: only ever fast-forward it.
    if (!gitOk(["merge", "--ff-only", "--quiet", store.remoteRef], store.root)) {
      log(`adrctl: warning: ${store.root} has diverged from ${store.remoteRef}; reading it as-is`);
    }
  }
}

/**
 * The cache clone is owned by adrctl and must track origin exactly, or every read goes
 * stale. Anything found in it is preserved (stash, backup branch), then it is reset.
 */
function resetCache(store: Store): void {
  const root = store.root;
  if (statusPorcelain(root)) {
    const stash = run(
      ["git", ...TOOL_IDENTITY, "stash", "push", "--include-untracked", "--quiet", "-m", `adrctl: edits found in the cache ${today()}`],
      { cwd: root, check: false },
    );
    if (stash.status !== 0) {
      log(`adrctl: warning: cache ${root} has local edits that could not be stashed; reading it as-is`);
      return;
    }
    log(
      `adrctl: warning: the ADR cache had local edits; they were stashed (git -C "${root}" stash list). ` +
        "Change ADRs through worktrees: adrctl new / status / worktree.",
    );
  }
  const ahead = git(["rev-list", "--count", `${store.remoteRef}..HEAD`], root, false);
  if (ahead && ahead !== "0") {
    const backup = `adrctl-backup/${Date.now()}`;
    git(["branch", backup, "HEAD"], root, false);
    log(`adrctl: warning: the ADR cache had ${ahead} local commit(s); kept them on branch ${backup} (git -C "${root}")`);
  }
  git(["checkout", "--quiet", "-B", store.branch, store.remoteRef], root, false);
}

export function requireAdrs(store: Store): Adr[] {
  sync(store);
  if (!isDir(store.adrDir)) {
    const hint =
      store.mode === "local"
        ? "run `adrctl connect <git-url>` in your code repository, or `adrctl init` to create an ADR repository"
        : `is \`dir\` in ${CONFIG_NAME} correct?`;
    throw new AdrError(`ADR directory not found: ${store.adrDir} (${hint})`);
  }
  return loadAdrs(store.adrDir);
}

// ---------------------------------------------------------------------------
// branch contents
// ---------------------------------------------------------------------------

/**
 * ADR-directory files changed on `ref` since it forked from main, relative to the store
 * root. With `workingTree`, the fork point is compared with the working tree instead
 * (committed and uncommitted changes to tracked files; see untrackedNames for the rest).
 */
export function branchDiffNames(store: Store, ref: string, opts: { filter?: string; workingTree?: boolean } = {}): string[] {
  const base = git(["merge-base", ref, store.remoteRef], store.root, false);
  if (!base) return [];
  const args = ["diff", "--name-only", "--relative", "--no-renames", "-z"];
  if (opts.filter) args.push(`--diff-filter=${opts.filter}`);
  args.push(base);
  if (!opts.workingTree) args.push(ref);
  args.push("--", store.dir);
  return splitZ(run(["git", ...args], { cwd: store.root, check: false }).stdout);
}

/** Untracked (not ignored) files under the ADR directory, relative to the store root. */
export function untrackedNames(store: Store): string[] {
  return splitZ(
    run(["git", "ls-files", "--others", "--exclude-standard", "-z", "--", store.dir], { cwd: store.root, check: false }).stdout,
  );
}

/**
 * True when `ref`'s ADR changes are on main: merged normally (ancestor), or squash- or
 * rebase-merged, meaning every ADR file version the branch produced appears somewhere
 * in main's history (so later edits on main do not make it look unmerged).
 */
export function branchMerged(store: Store, ref: string, files?: readonly string[]): boolean {
  // Callers only ask about pushed proposal branches, which always carry commits, so
  // being an ancestor of main means it was merged (not merely created from main).
  if (gitOk(["merge-base", "--is-ancestor", ref, store.remoteRef], store.root)) return true;
  const changed = files ?? branchDiffNames(store, ref);
  if (changed.length === 0) return false;
  for (const f of changed) {
    const blob = git(["rev-parse", "--verify", "--quiet", store.treePath(ref, f)], store.root, false);
    if (!blob) {
      // Deleted on the branch: merged if main no longer has it.
      if (gitOk(["cat-file", "-e", store.treePath(store.remoteRef, f)], store.root)) return false;
      continue;
    }
    const raw = run(["git", "log", "--format=", "--raw", "--no-abbrev", "--no-renames", store.remoteRef, "--", f], {
      cwd: store.root,
      check: false,
    }).stdout;
    if (!lines(raw).some((l) => l.startsWith(":") && l.split(/\s+/)[3] === blob)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// numbering
// ---------------------------------------------------------------------------

/** adr/* refs: remote-tracking (after the last fetch) and local, minus `exclude`. */
function adrRefs(store: Store, exclude: string | null): string[] {
  const refs = lines(
    git(["for-each-ref", "--format=%(refname)", "refs/remotes/origin/adr/", "refs/heads/adr/"], store.root, false),
  );
  return refs.filter(
    (r) => !exclude || (r !== `refs/heads/${exclude}` && r !== `refs/remotes/origin/${exclude}`),
  );
}

/**
 * Numbers claimed by in-flight work: every ADR file on any adr/* branch (so a second
 * ADR on a branch, or one added on an update branch, counts), plus `adr/NNNN-*` branch
 * names on the remote right now (which catches pushes made since our last fetch).
 */
export function remoteClaims(store: Store, excludeBranch: string | null = null): Set<number> {
  const claims = new Set<number>();
  const claimName = (name: string): void => {
    const m = CLAIM_BRANCH_RE.exec(name);
    if (m) claims.add(Number.parseInt(m[1]!, 10));
  };
  if (!store.offline && store.hasOrigin()) {
    const proc = run(["git", "ls-remote", "--heads", "origin", "refs/heads/adr/*"], { cwd: store.root, check: false });
    for (const line of lines(proc.status === 0 ? proc.stdout : "")) {
      const i = line.indexOf("refs/heads/");
      const name = i >= 0 ? line.slice(i + "refs/heads/".length) : "";
      if (name && name !== excludeBranch) claimName(name);
    }
  }
  for (const ref of adrRefs(store, excludeBranch)) {
    claimName(ref.replace(/^refs\/(?:remotes\/origin|heads)\//, ""));
    const listing = git(["ls-tree", "--name-only", store.treePath(ref, store.dir)], store.root, false);
    for (const n of numbersInNames(lines(listing))) claims.add(n);
  }
  return claims;
}

export function publishedNumbers(store: Store): Set<number> {
  if (!store.hasRemote()) return new Set();
  const listing = git(["ls-tree", "--name-only", store.treePath(store.remoteRef, store.dir)], store.root, false);
  return numbersInNames(lines(listing));
}

export function nextNumber(store: Store): number {
  const taken = new Set<number>([
    ...numbersInNames(listMarkdown(store.adrDir)),
    ...publishedNumbers(store),
    ...remoteClaims(store),
  ]);
  return Math.max(0, ...taken) + 1;
}

// ---------------------------------------------------------------------------
// proposal worktrees
// ---------------------------------------------------------------------------

/**
 * Record branch/dir in the ADR clone's git config. Worktrees share that config, so
 * commands run inside them (`adrctl -C <worktree> ...`) use the same settings even when
 * the ADR repository has no .adr.json of its own.
 */
export function rememberSettings(store: Store): void {
  for (const [key, value] of [
    ["branch", store.branch],
    ["dir", store.dir],
  ] as const) {
    if (git(["config", "--get", `adrctl.${key}`], store.root, false) !== value) {
      git(["config", `adrctl.${key}`, value], store.root, false);
    }
  }
}

/** Keep worktree paths short: Windows tools still trip over paths longer than 260 characters. */
export function shortDirName(name: string, maxLen = 28): string {
  return name.length <= maxLen ? name : rstripChars(name.slice(0, maxLen), "-");
}

/** `git worktree add` into `work`, with the store's settings remembered for it. */
export function addWorktree(store: Store, work: string, gitArgs: string[]): void {
  if (exists(work)) throw new AdrError(`worktree already exists: ${work}; edit there or run \`adrctl cleanup\``);
  fs.mkdirSync(path.dirname(work), { recursive: true });
  rememberSettings(store);
  git(["worktree", "add", "--quiet", ...gitArgs], store.root);
}

/** Remove a worktree and its branch. Returns false (and keeps the branch) if git refused. */
export function removeWorktree(store: Store, branch: string, work: string, force: boolean): { ok: boolean; error: string } {
  const proc = run(["git", "worktree", "remove", ...(force ? ["--force"] : []), work], { cwd: store.root, check: false });
  if (proc.status !== 0) return { ok: false, error: proc.stderr.trim() };
  git(["branch", "-D", branch], store.root, false);
  return { ok: true, error: "" };
}

/** Create an `adr/update-<name>` worktree from the latest main of a shared store. */
export function makeUpdateWorktree(store: Store, name: string): { work: string; branch: string } {
  if (!store.hasRemote()) throw new AdrError(`${store.remoteRef} not found in ${store.root}`);
  const branch = `adr/update-${name}`;
  const work = path.join(store.worktreeRoot(), shortDirName(`update-${name}`));
  addWorktree(store, work, ["--no-track", "-b", branch, work, store.remoteRef]);
  return { work, branch };
}

/**
 * A worktree on a new `adr/<base>` branch from the latest main, adding -2, -3, ... to the
 * name while a branch or directory by that name already exists (e.g. a second import).
 */
export function makeFreshWorktree(store: Store, base: string): { work: string; branch: string } {
  if (!store.hasRemote()) throw new AdrError(`${store.remoteRef} not found in ${store.root}`);
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "" : `-${i}`;
    const branch = `adr/${base}${suffix}`;
    const work = path.join(store.worktreeRoot(), shortDirName(base) + suffix);
    const taken =
      exists(work) ||
      gitOk(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], store.root) ||
      gitOk(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], store.root);
    if (taken) continue;
    addWorktree(store, work, ["--no-track", "-b", branch, work, store.remoteRef]);
    return { work, branch };
  }
}

export interface WorktreeInfo {
  worktree: string;
  branch: string;
}

/** Worktrees of the store's clone that live under adrctl's worktree directory. */
export function listWorktrees(store: Store): WorktreeInfo[] {
  const root = store.worktreeRoot();
  const result: WorktreeInfo[] = [];
  const listing = git(["worktree", "list", "--porcelain"], store.root, false);
  for (const entry of listing.split(/\r?\n\r?\n/).filter((e) => e.trim())) {
    const fields = new Map<string, string>();
    for (const line of lines(entry)) {
      const i = line.indexOf(" ");
      if (i > 0) fields.set(line.slice(0, i), line.slice(i + 1));
    }
    const wt = path.normalize(fields.get("worktree") ?? "");
    const branch = (fields.get("branch") ?? "").replace(/^refs\/heads\//, "");
    if (wt && isWithin(wt, root)) result.push({ worktree: wt, branch });
  }
  return result;
}
