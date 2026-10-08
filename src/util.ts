import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** A user-facing error; printed without a stack trace. */
export class AdrError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdrError";
  }
}

export function log(msg: string): void {
  process.stderr.write(msg + "\n");
}

export function out(msg = ""): void {
  process.stdout.write(msg + "\n");
}

/** Today's date in local time, YYYY-MM-DD. (toISOString() would be UTC.) */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

export function fmtId(n: number): string {
  return `ADR-${pad4(n)}`;
}

export function slugify(text: string, maxLen = 60): string {
  let slug = stripChars(text.toLowerCase().replace(/[^a-z0-9]+/g, "-"), "-");
  if (slug.length > maxLen) {
    const cut = slug.slice(0, maxLen);
    const i = cut.lastIndexOf("-");
    slug = (i >= 0 ? cut.slice(0, i) : cut) || cut;
  }
  return slug || "decision";
}

/** Accept 12, 0012, ADR-12, adr-0012 or 0012-some-title.md. */
export function parseId(value: string | number): number {
  const raw = baseName(String(value)).trim();
  const m = /^(?:adr-?)?(\d+)/i.exec(raw);
  if (!m) throw new AdrError(`not an ADR id: '${value}' (expected e.g. ADR-0012 or 12)`);
  return Number.parseInt(m[1]!, 10);
}

/** Flatten repeatable, comma-separated option values. */
export function splitCsv(values: readonly string[] | string | undefined | null): string[] {
  if (values == null) return [];
  const list = typeof values === "string" ? [values] : values;
  return list.flatMap((v) => String(v).split(",").map((x) => x.trim()).filter(Boolean));
}

/** Last path component; accepts both separators (git prints '/'). */
export function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? "";
}

export function stripChars(s: string, chars: string): string {
  return rstripChars(lstripChars(s, chars), chars);
}

export function lstripChars(s: string, chars: string): string {
  let i = 0;
  while (i < s.length && chars.includes(s[i]!)) i++;
  return s.slice(i);
}

export function rstripChars(s: string, chars: string): string {
  let j = s.length;
  while (j > 0 && chars.includes(s[j - 1]!)) j--;
  return s.slice(0, j);
}

/** Like Python's str.splitlines(): no trailing empty element, [] for "". */
export function lines(s: string): string[] {
  if (s === "") return [];
  const parts = s.split(/\r\n|\r|\n/);
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** Replace every occurrence literally (no `$&` interpretation, unlike String.replace). */
export function replaceAllLiteral(s: string, find: string, replacement: string): string {
  return s.split(find).join(replacement);
}

export const byNumber = (a: number, b: number): number => a - b;

// ---------------------------------------------------------------------------
// processes
// ---------------------------------------------------------------------------

export interface Proc {
  status: number;
  stdout: string;
  stderr: string;
}

const whichCache = new Map<string, string | null>();

/**
 * Absolute path of an executable found on PATH. Unlike a bare spawn on Windows, this
 * never considers the current directory, so a git.exe planted in a repository is not
 * run. On Windows only .exe/.com are accepted (.cmd/.bat would need a shell).
 */
export function which(name: string): string | null {
  const cached = whichCache.get(name);
  if (cached !== undefined) return cached;
  let found: string | null = null;
  const exts = process.platform === "win32" ? [".exe", ".com"] : [""];
  for (const dir of (process.env["PATH"] ?? "").split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue; // skip "", "." and other relative entries
    for (const ext of exts) {
      const cand = path.join(dir, name + ext);
      if (isExecutableFile(cand)) {
        found = cand;
        break;
      }
    }
    if (found) break;
  }
  whichCache.set(name, found);
  return found;
}

function isExecutableFile(p: string): boolean {
  try {
    if (!fs.statSync(p).isFile()) return false;
    if (process.platform !== "win32") fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function run(cmd: string[], opts: { cwd?: string; check?: boolean } = {}): Proc {
  const { cwd, check = true } = opts;
  if (cwd && !isDir(cwd)) throw new AdrError(`directory not found: ${cwd}`);
  const exe = which(cmd[0]!);
  if (!exe) throw new AdrError(`command not found: ${cmd[0]}`);
  const r = spawnSync(exe, cmd.slice(1), {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    env: childEnv(),
    timeout: commandTimeoutMs(),
  });
  if (r.error) {
    if ((r.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
      throw new AdrError(`\`${cmd.join(" ")}\` timed out after ${commandTimeoutMs() / 1000}s (set ADRCTL_TIMEOUT to change)`);
    }
    throw new AdrError(`${cmd[0]} failed to start: ${r.error.message}`);
  }
  const proc: Proc = { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  if (check && proc.status !== 0) {
    const detail = (proc.stderr || proc.stdout).trim();
    throw new AdrError(`\`${cmd.join(" ")}\` failed: ${detail}`);
  }
  return proc;
}

/** Seconds before a child process (git, gh) is killed: ADRCTL_TIMEOUT, default 600. */
function commandTimeoutMs(): number {
  const s = Number.parseInt(process.env["ADRCTL_TIMEOUT"] ?? "", 10);
  return (Number.isFinite(s) && s > 0 ? s : 600) * 1000;
}

/**
 * Environment for child processes. Without a terminal (an agent, CI), git must fail
 * instead of waiting forever for a username or password nobody can type.
 */
function childEnv(): NodeJS.ProcessEnv {
  if (process.stdin.isTTY) return process.env;
  return { GIT_TERMINAL_PROMPT: "0", ...process.env };
}

/** Run git and return trimmed stdout. */
export function git(args: string[], cwd?: string, check = true): string {
  return run(["git", ...args], { cwd, check }).stdout.trim();
}

export function gitOk(args: string[], cwd?: string): boolean {
  return run(["git", ...args], { cwd, check: false }).status === 0;
}

export function gitToplevel(dir: string): string | null {
  const proc = run(["git", "rev-parse", "--show-toplevel"], { cwd: dir, check: false });
  if (proc.status !== 0) return null;
  return resolvePath(proc.stdout.trim());
}

export function hasCommand(name: string): boolean {
  return which(name) !== null;
}

/** Split NUL-separated git output (from -z), dropping the empty tail. */
export function splitZ(s: string): string[] {
  return s.split("\0").filter((x) => x !== "");
}

export function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Run `fn` while holding an exclusive cross-process lock (a directory, created
 * atomically). Locks older than `staleMs` are assumed to belong to a crashed process.
 */
export function withLock<T>(lockDir: string, fn: () => T, waitMs = 120_000, staleMs = 600_000): T {
  fs.mkdirSync(path.dirname(lockDir), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "EPERM") throw err;
      try {
        if (Date.now() - fs.statSync(lockDir).mtimeMs > staleMs) {
          fs.rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue; // released between mkdir and stat
      }
      if (Date.now() - start > waitMs) {
        throw new AdrError(`timed out waiting for another adrctl process (lock ${lockDir}); delete it if none is running`);
      }
      sleepMs(50 + Math.floor(Math.random() * 100));
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
}

/** fs.renameSync with retries for Windows, where scanners briefly hold new files open. */
export function renameWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw err;
      sleepMs(100);
    }
  }
}

// ---------------------------------------------------------------------------
// files and paths
// ---------------------------------------------------------------------------

export function readText(p: string): string {
  return fs.readFileSync(p, "utf8").replace(/^﻿/, "");
}

/** Write with LF endings, or CRLF when the file being replaced used CRLF. */
export function writeText(p: string, text: string, like?: string | null): void {
  let t = replaceAllLiteral(text, "\r\n", "\n");
  if (like != null && like.includes("\r\n")) t = replaceAllLiteral(t, "\n", "\r\n");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, t, "utf8");
}

export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function exists(p: string): boolean {
  return fs.existsSync(p);
}

export function expandUser(p: string): string {
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(1));
  return p;
}

/**
 * Absolute, symlink-free path, like Python's Path.resolve(strict=False): the longest
 * existing prefix goes through realpath (which also expands Windows 8.3 short names),
 * and the rest is appended.
 */
export function resolvePath(p: string): string {
  const abs = path.resolve(expandUser(p));
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** True when `child` is `parent` or inside it (case-insensitive on Windows). */
export function isWithin(child: string, parent: string): boolean {
  const rel = path.relative(resolvePath(parent), resolvePath(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

export function samePath(a: string, b: string): boolean {
  return path.relative(a, b) === "";
}

/** Markdown files directly inside `dir`, sorted by name. */
export function listMarkdown(dir: string): string[] {
  if (!isDir(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".md") && isFile(path.join(dir, n)))
    .sort();
}

/** All files below `dir` as sorted, '/'-separated relative paths. */
export function walkFiles(dir: string): string[] {
  const outFiles: string[] = [];
  const visit = (rel: string): void => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(childRel);
      else if (entry.isFile()) outFiles.push(childRel);
    }
  };
  visit("");
  return outFiles.sort();
}
