// Shared test setup. Git runs hermetically: an empty global config, no system config and
// a fixed identity, like a fresh CI runner, so tests never depend on the developer's setup.

import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFrontMatter, splitFrontMatter } from "../src/frontmatter.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BUNDLE = path.join(ROOT, "plugins", "adr", "scripts", "adrctl.mjs");
export const TEMPLATES = path.join(ROOT, "plugins", "adr", "templates");
export const FIXTURES = path.join(ROOT, "tests", "fixtures");

const GIT_HOME = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "adrctl-githome-")));
fs.writeFileSync(path.join(GIT_HOME, "gitconfig"), "");
export const BASE_ENV: NodeJS.ProcessEnv = { ...process.env };
for (const k of Object.keys(BASE_ENV)) if (k.startsWith("ADRCTL_") || k.startsWith("GIT_")) delete BASE_ENV[k];
Object.assign(BASE_ENV, {
  GIT_CONFIG_GLOBAL: path.join(GIT_HOME, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "t@example.com",
  ADRCTL_CONFIG: path.join(GIT_HOME, "no-user-config.json"),
});
after(() => fs.rmSync(GIT_HOME, { recursive: true, force: true }));

export const GOOD_BODY = (title: string): string => `
# ${title}

## Context and Problem Statement

We need to decide this.

## Considered Options

* A
* B

## Decision Outcome

Chosen option: "A", because it is better.

### Consequences

* Good, because it works.

### Confirmation

* All code under src/db uses the repository layer.
`;

export const ACCEPTED = "status: accepted\ndate: 2026-01-01\ndecision-makers: [x]";
export const adrText = (title: string, fm: string): string => `---\n${fm}\n---\n${GOOD_BODY(title)}`;

export function git(args: string[], cwd: string, env: NodeJS.ProcessEnv = BASE_ENV): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}

export function exists(p: string): boolean {
  return fs.existsSync(p);
}

export function frontMatter(file: string): Record<string, unknown> {
  const { lines: fm } = splitFrontMatter(fs.readFileSync(file, "utf8"));
  return parseFrontMatter(fm ?? []).data;
}

export interface RunOpts {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** Expected exit status; null accepts any. Default 0. */
  expect?: number | null;
}

/** Run the bundled CLI; fail the test on an unexpected exit status. */
export function runAdrctl(args: string[], opts: RunOpts): SpawnSyncReturns<string> {
  const r = spawnSync(process.execPath, [BUNDLE, ...args], { cwd: opts.cwd, env: opts.env ?? BASE_ENV, encoding: "utf8" });
  const expect = opts.expect === undefined ? 0 : opts.expect;
  if (expect !== null && r.status !== expect) {
    assert.fail(`adrctl ${args.join(" ")} exited ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }
  return r;
}

/** A fresh, real-pathed temporary directory, removed after the test file. */
export function tempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/** The `run: |` script of a named step in a workflow template. */
export function workflowScript(file: string, step: string, dir = "decisions"): string {
  const ls = fs.readFileSync(file, "utf8").split(/\r?\n/);
  const at = ls.findIndex((l) => l.includes(`name: ${step}`));
  assert.ok(at >= 0, `step '${step}' not found in ${file}`);
  const runAt = ls.findIndex((l, i) => i > at && /^\s+run: \|\s*$/.test(l));
  const indent = ls[runAt]!.search(/\S/);
  const body: string[] = [];
  for (const l of ls.slice(runAt + 1)) {
    if (l.trim() && l.search(/\S/) <= indent) break;
    body.push(l.slice(indent + 2));
  }
  return body.join("\n").split("{{dir}}").join(dir);
}

/**
 * A bash >= 4.4 (the workflows use `mapfile -d`, as on GitHub's Ubuntu runners), or null
 * (then the workflow-script tests are skipped, e.g. on macOS's bash 3.2).
 */
export function bashPath(): string | null {
  let cand = "/bin/bash";
  if (process.platform === "win32") {
    const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout.trim(); // .../mingw64/libexec/git-core
    cand = path.resolve(exec, "..", "..", "..", "bin", "bash.exe");
  }
  if (!exists(cand)) return null;
  const v = spawnSync(cand, ["-c", 'echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}"'], { encoding: "utf8" }).stdout.trim().split(" ");
  const [major, minor] = v.map(Number);
  return major! > 4 || (major === 4 && minor! >= 4) ? cand : null;
}
