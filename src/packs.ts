// Where a decision pack comes from: a JSON-ADR file, a directory (or local repository)
// containing one, or a git repository fetched into adrctl's cache.

import * as fs from "node:fs";
import * as path from "node:path";
import { cacheHome, looksLikeUrl, repoSlug } from "./store.ts";
import { AdrError, exists, expandUser, git, isDir, isFile, run, withLock } from "./util.ts";

export interface PackSource {
  /** The JSON-ADR file to read. */
  file: string;
  /** Where it came from, for provenance: a path, or `url#ref`. */
  origin: string;
  /** The commit the pack was read at, for git sources. */
  commit: string | null;
}

/** Where a pack is looked for inside a directory or repository, unless --pack-path says. */
export const DEFAULT_PACK_FILES = ["pack.json", "adr-pack/pack.json"];

export interface PackSourceOptions {
  cwd: string;
  packPath?: string;
  ref?: string;
  offline: boolean;
}

export function resolvePackSource(spec: string, opts: PackSourceOptions): PackSource {
  if (looksLikeUrl(spec)) return fromGit(spec, opts);
  const local = path.resolve(opts.cwd, expandUser(spec));
  if (isFile(local)) {
    if (opts.packPath || opts.ref) throw new AdrError("--pack-path and --ref apply to a directory or repository, not a file");
    return { file: local, origin: local, commit: null };
  }
  if (isDir(local)) {
    // A ref of a local repository is read from git, not from its working tree.
    if (opts.ref) return fromGit(local, opts);
    return { file: findPackFile(local, opts.packPath, spec), origin: local, commit: null };
  }
  throw new AdrError(
    `pack not found: ${spec} (expected a JSON-ADR file, a directory containing ${DEFAULT_PACK_FILES.join(" or ")}, or a git URL)`,
  );
}

function findPackFile(dir: string, sub: string | undefined, label: string): string {
  const candidates = sub ? [path.join(dir, sub)] : DEFAULT_PACK_FILES.map((f) => path.join(dir, f));
  for (const c of candidates) {
    if (isFile(c)) return c;
    if (isDir(c) && isFile(path.join(c, "pack.json"))) return path.join(c, "pack.json");
  }
  throw new AdrError(`no pack found in ${label}: looked for ${candidates.map((c) => path.relative(dir, c) || c).join(", ")}`);
}

/** Fetch `ref` (default: the remote's HEAD) of a repository into the cache, shallowly. */
function fromGit(url: string, opts: PackSourceOptions): PackSource {
  const key = `${url}#${opts.ref ?? ""}`;
  const dir = path.join(cacheHome(), "packs", repoSlug(key));
  withLock(path.join(cacheHome(), "locks", `pack-${repoSlug(key)}`), () => {
    if (!exists(path.join(dir, ".git"))) {
      if (opts.offline) throw new AdrError(`no cached copy of ${url} yet and --offline was given`);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      git(["init", "--quiet"], dir);
      git(["remote", "add", "origin", url], dir);
    }
    if (opts.offline) return;
    const depth = looksLikeUrl(url) ? ["--depth", "1"] : []; // shallow fetches from a local path are refused
    const fetched = run(["git", "fetch", "--quiet", ...depth, "origin", opts.ref ?? "HEAD"], { cwd: dir, check: false });
    if (fetched.status !== 0) {
      throw new AdrError(`could not fetch ${opts.ref ?? "the default branch"} of ${url}: ${fetched.stderr.trim()}`);
    }
    git(["checkout", "--quiet", "--force", "--detach", "FETCH_HEAD"], dir);
  });
  const commit = git(["rev-parse", "HEAD"], dir, false) || null;
  return { file: findPackFile(dir, opts.packPath, url), origin: opts.ref ? `${url}#${opts.ref}` : url, commit };
}
