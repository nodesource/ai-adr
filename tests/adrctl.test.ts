// Tests for adrctl. Unit tests import the TypeScript sources directly; workflow tests
// drive the bundled CLI (plugins/adr/scripts/adrctl.mjs) against real git repositories,
// including agents on separate machines sharing one ADR repository through a bare remote.
//
// Git runs hermetically: an empty global config, no system config and a fixed identity,
// like a fresh CI runner. Run with `npm test` (builds first). Needs Node >= 22.18.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanTitle, loadAdrs } from "../src/adr.ts";
import { parse } from "../src/cli.ts";
import { inlineList, parseFrontMatter, setFrontMatter, splitFrontMatter } from "../src/frontmatter.ts";
import { globProblem, pathMatches, repoMatches } from "../src/glob.ts";
import { AdrError, lines, parseId, slugify, which } from "../src/util.ts";
import { validateAdrs } from "../src/validate.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = path.join(ROOT, "plugins", "adr", "scripts", "adrctl.mjs");
const TEMPLATES = path.join(ROOT, "plugins", "adr", "templates");

const GIT_HOME = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "adrctl-githome-")));
fs.writeFileSync(path.join(GIT_HOME, "gitconfig"), "");
const BASE_ENV: NodeJS.ProcessEnv = { ...process.env };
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

const GOOD_BODY = (title: string): string => `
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

const ACCEPTED = "status: accepted\ndate: 2026-01-01\ndecision-makers: [x]";
const adrText = (title: string, fm: string): string => `---\n${fm}\n---\n${GOOD_BODY(title)}`;

function git(args: string[], cwd: string, env: NodeJS.ProcessEnv = BASE_ENV): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}

function frontMatter(file: string): Record<string, unknown> {
  const { lines: fm } = splitFrontMatter(fs.readFileSync(file, "utf8"));
  return parseFrontMatter(fm ?? []).data;
}

/** The `run: |` script of a named step in a workflow template. */
function workflowScript(file: string, step: string, dir = "decisions"): string {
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
function bashPath(): string | null {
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

function exists(p: string): boolean {
  return fs.existsSync(p);
}

// ---------------------------------------------------------------------------
// unit tests
// ---------------------------------------------------------------------------

describe("front matter", () => {
  test("parses scalars, inline and block lists, comments", () => {
    const { data, errors } = parseFrontMatter([
      "status: accepted  # comment",
      "date: 2026-01-02",
      `tags: [db, "a, b", 'c']`,
      "paths:",
      '  - "src/**"',
      "  - lib/*.py",
      "superseded-by:",
      'title: "x # not a comment"',
    ]);
    assert.deepEqual(errors, []);
    assert.equal(data["status"], "accepted");
    assert.deepEqual(data["tags"], ["db", "a, b", "c"]);
    assert.deepEqual(data["paths"], ["src/**", "lib/*.py"]);
    assert.equal(data["superseded-by"], null);
    assert.equal(data["title"], "x # not a comment");
  });

  test("an apostrophe inside a word is not a quote", () => {
    const { data, errors } = parseFrontMatter(["decision-makers: [alice, Sean O'Brien]  # owners"]);
    assert.deepEqual(errors, []);
    assert.deepEqual(data["decision-makers"], ["alice", "Sean O'Brien"]);
    assert.deepEqual(inlineList("[Sean O'Brien, bob]"), ["Sean O'Brien", "bob"]);
  });

  test("escaped quotes and control characters survive a rewrite", () => {
    const { data } = parseFrontMatter(['title: "say \\"hi\\" # still the value"  # real comment']);
    assert.equal(data["title"], 'say "hi" # still the value');
    const values = ['say "hi"', "two\nlines", "tab\there", "back\\slash"];
    const text = setFrontMatter("---\n---\n", { tags: values, note: 'a "quoted" # thing' });
    const parsed = parseFrontMatter(splitFrontMatter(text).lines!);
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.data["tags"], values);
    assert.equal(parsed.data["note"], 'a "quoted" # thing');
  });

  test("setFrontMatter keeps comments and order, appends new keys", () => {
    const text = "---\nstatus: proposed  # one of\npaths:\n  - a\n  - b\ntags: []\n---\n\n# T\n";
    const result = setFrontMatter(text, { status: "accepted", paths: ["src/**"], "new-key": "v" });
    assert.ok(result.includes("status: accepted  # one of\n"));
    assert.ok(result.includes('paths: ["src/**"]\ntags: []\nnew-key: v\n---'));
    assert.deepEqual(parseFrontMatter(splitFrontMatter(result).lines!).data["paths"], ["src/**"]);
  });

  test("setFrontMatter replaces a whole block list, even across blank and comment lines", () => {
    const text = "---\npaths:\n  - a\n  # why b\n  - b\n\n# about tags\ntags: [t]\n---\n";
    const result = setFrontMatter(text, { paths: ["x"] });
    const { data, errors } = parseFrontMatter(splitFrontMatter(result).lines!);
    assert.deepEqual(errors, []);
    assert.deepEqual(data["paths"], ["x"]);
    assert.deepEqual(data["tags"], ["t"]);
    assert.ok(result.includes("\n\n# about tags\ntags: [t]"), "lines after the list are kept");
  });

  test("special values round-trip", () => {
    const values = ["*", "a: b", "#x", "-lead", "plain", "it's", "$& dollar"];
    const text = setFrontMatter("---\n---\n", { tags: values });
    const { data, errors } = parseFrontMatter(splitFrontMatter(text).lines!);
    assert.deepEqual(errors, []);
    assert.deepEqual(data["tags"], values);
  });
});

describe("globs", () => {
  test("pathMatches", () => {
    const m = pathMatches;
    assert.ok(m("src/db/**", "src/db/models/user.py"));
    assert.ok(m("src/db/", "src/db/x.py"));
    assert.ok(m("src/db", "src/db/x.py"));
    assert.ok(m("*.sql", "migrations/001.sql"));
    assert.ok(m("**/*.tf", "infra/main.tf"));
    assert.ok(m("**/*.tf", "main.tf"));
    assert.ok(m("services/*/Dockerfile", "services/api/Dockerfile"));
    assert.ok(!m("services/*/Dockerfile", "services/api/sub/Dockerfile"));
    assert.ok(!m("src/db/**", "src/dbx/y.py"));
    assert.ok(!m("*.sql", "migrations/001.sqlx"));
    assert.ok(m("./src/[ab]*.py", "src/a1.py"));
  });

  test("dotfiles, root anchors and dir/** matching the dir itself", () => {
    assert.ok(pathMatches(".github/workflows/**", ".github/workflows/ci.yml"));
    assert.ok(pathMatches(".env*", ".env"));
    assert.ok(pathMatches(".env*", "./config/.env.local"));
    assert.ok(!pathMatches(".github/**", "github/x.yml"));
    assert.ok(pathMatches("/Dockerfile", "Dockerfile"));
    assert.ok(!pathMatches("/Dockerfile", "services/api/Dockerfile"));
    assert.ok(pathMatches("Dockerfile", "services/api/Dockerfile"), "unanchored still matches anywhere");
    assert.ok(pathMatches("infra/**", "infra"));
    assert.ok(pathMatches("infra/**", "infra/main.tf"));
  });

  test("invalid character classes never throw and are reported", () => {
    assert.ok(!repoMatches("svc-[z-a]", "svc-a"));
    assert.ok(repoMatches("svc-[z-a]", "svc-[z-a]"), "treated literally");
    assert.ok(!pathMatches("src/[a-Z]*.ts", "src/b.ts"));
    assert.match(globProblem("src/[a-Z]*.ts") ?? "", /invalid character class/);
    assert.match(globProblem("src/[abc") ?? "", /unclosed/);
    assert.equal(globProblem("src/[ab]*.ts"), null);
  });

  test("repoMatches is fnmatch-like and case-insensitive", () => {
    assert.ok(repoMatches("payments-*", "Payments-Service"));
    assert.ok(repoMatches("*", "anything"));
    assert.ok(!repoMatches("payments-*", "billing"));
    assert.ok(repoMatches("svc-[ab]", "svc-a"));
  });
});

describe("utilities", () => {
  test("parseId", () => {
    for (const v of ["12", "0012", "ADR-12", "adr-0012", "0012-some-title.md"]) assert.equal(parseId(v), 12);
    assert.throws(() => parseId("nope"), AdrError);
  });

  test("slugify and title cleanup", () => {
    assert.equal(slugify("Use PostgreSQL for Orders!"), "use-postgresql-for-orders");
    assert.equal(cleanTitle("12-factor configuration", 2), "12-factor configuration");
    assert.equal(cleanTitle("3-tier architecture", 3), "3-tier architecture");
    assert.equal(cleanTitle("99.9% availability SLO", 9), "99.9% availability SLO");
    assert.equal(cleanTitle("2.0 API versioning", 2), "2.0 API versioning");
    assert.equal(cleanTitle("ADR-0002: Use Kafka", 2), "Use Kafka");
    assert.equal(cleanTitle("2. Use Kafka", 2), "Use Kafka", "adr-tools style, own number only");
    assert.equal(cleanTitle("7. Use Kafka", 2), "7. Use Kafka");
  });

  test("lines behaves like Python splitlines", () => {
    assert.deepEqual(lines(""), []);
    assert.deepEqual(lines("a\r\nb\n"), ["a", "b"]);
  });

  test("which ignores the current directory and relative PATH entries", (t) => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "adrctl-which-")));
    const tool = (name: string): string => {
      const file = path.join(dir, process.platform === "win32" ? `${name}.exe` : name);
      fs.writeFileSync(file, "#!/bin/sh\n");
      fs.chmodSync(file, 0o755);
      return file;
    };
    const planted = `adrctl-planted-${process.pid}`;
    const listed = `adrctl-listed-${process.pid}`;
    tool(planted);
    const listedFile = tool(listed);
    const saved = { cwd: process.cwd(), path: process.env["PATH"] };
    t.after(() => {
      process.chdir(saved.cwd);
      process.env["PATH"] = saved.path;
      fs.rmSync(dir, { recursive: true, force: true });
    });
    process.chdir(dir);
    process.env["PATH"] = `.${path.delimiter}${saved.path}`;
    assert.equal(which(planted), null, "a tool in the cwd is not found, even with '.' on PATH");
    process.env["PATH"] = `${dir}${path.delimiter}${saved.path}`;
    assert.equal(which(listed), listedFile, "absolute PATH entries are searched");
    assert.ok(path.isAbsolute(which("git") ?? ""), "real tools resolve to an absolute path");
  });
});

describe("command line", () => {
  const run = (argv: string[]) => {
    const r = parse(argv);
    assert.equal(r.kind, "run");
    return r.kind === "run" ? r.args : (undefined as never);
  };

  test("common options before or after the command", () => {
    const a = run(["-C", "/x", "list", "--json", "--status", "accepted", "--status=proposed"]);
    assert.equal(a.command, "list");
    assert.equal(a.chdir, "/x");
    assert.equal(a.json, true);
    assert.deepEqual(a.status, ["accepted", "proposed"]);
  });

  test("--diff takes an optional value", () => {
    assert.equal(run(["relevant", "--diff"]).diff, "auto");
    assert.equal(run(["relevant", "--diff", "--json"]).diff, "auto");
    assert.equal(run(["relevant", "--diff", "origin/main", "a.py"]).diff, "origin/main");
    assert.deepEqual(run(["relevant", "--diff", "origin/main", "a.py"]).files, ["a.py"]);
  });

  test("positionals", () => {
    const s = run(["status", "12", "accepted", "--decision-makers", "a,b"]);
    assert.equal(s.id, "12");
    assert.equal(s.newStatus, "accepted");
    assert.equal(run(["renumber", "3"]).newNumber, undefined);
    assert.equal(run(["renumber", "0003-x.md", "7"]).newNumber, "7");
    assert.deepEqual(run(["new", "Use", "Kafka", "-C", "x"]).title, ["Use", "Kafka"]);
    assert.equal(run(["checkout", "ADR-0002"]).ref, "ADR-0002");
    assert.equal(run(["validate", "--require-decided", "a.md"]).requireDecided, true);
  });

  test("usage errors name the right argument", () => {
    assert.throws(() => parse(["list", "--bogus"]), /unrecognized option/);
    assert.throws(() => parse(["show"]), /missing argument ID/);
    assert.throws(() => parse(["status", "12"]), /missing argument STATUS/);
    assert.throws(() => parse(["relevant", "--format", "xml"]), /invalid value/);
    assert.throws(() => parse(["nope"]), /unknown command/);
  });
});

describe("validation", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "adrctl-unit-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, fm: string, title = name): void => fs.writeFileSync(path.join(dir, name), adrText(title, fm));

  test("supersession, duplicates, dangling references, naming", () => {
    write("0001-a.md", "status: superseded\ndate: 2026-01-01\ndecision-makers: [x]\nsuperseded-by: ADR-0002");
    write("0002-b.md", "status: proposed\ndate: 2026-01-01\nsupersedes: [ADR-0001]");
    write("0002-dup.md", "status: proposed\ndate: 2026-01-01");
    write("0003-c.md", "status: accepted\ndate: 2026-01-01\nrelated: [ADR-0099]");
    fs.writeFileSync(path.join(dir, "04-bad.md"), "x");
    const issues = validateAdrs(loadAdrs(dir), dir);
    const msgs = issues.map((i) => `${i.level} ${i.file}: ${i.message}`).join("\n");
    assert.match(msgs, /must be accepted before/);
    assert.match(msgs, /duplicate number ADR-0002/);
    assert.match(msgs, /ADR-0099, which does not exist/);
    assert.match(msgs, /04-bad\.md: looks like an ADR/);
    const noDeciders = (level: string) => (i: { level: string; file: string; message: string }) =>
      i.level === level && i.file === "0003-c.md" && i.message.includes("no decision-makers");
    assert.ok(issues.some(noDeciders("warning")), "a warning by default");
    assert.ok(validateAdrs(loadAdrs(dir), dir, { strict: true }).some(noDeciders("error")), "an error with --strict");
  });

  test("supersession chains and deprecated replacements stay valid", () => {
    write("0001-a.md", `status: superseded\ndate: 2026-01-01\ndecision-makers: [x]\nsuperseded-by: ADR-0002`);
    write("0002-b.md", `status: superseded\ndate: 2026-01-01\ndecision-makers: [x]\nsupersedes: [ADR-0001]\nsuperseded-by: ADR-0003`);
    write("0003-c.md", `${ACCEPTED}\nsupersedes: [ADR-0002]`);
    assert.deepEqual(validateAdrs(loadAdrs(dir), dir, { strict: true }), []);
    write("0003-c.md", `status: deprecated\ndate: 2026-01-01\ndecision-makers: [x]\nsupersedes: [ADR-0002]`);
    assert.deepEqual(validateAdrs(loadAdrs(dir), dir, { strict: true }), []);
    write("0003-c.md", `status: rejected\ndate: 2026-01-01\ndecision-makers: [x]\nsupersedes: [ADR-0002]`);
    const issues = validateAdrs(loadAdrs(dir), dir, { strict: true });
    assert.ok(issues.some((i) => i.file === "0002-b.md" && /which was rejected; restore ADR-0002/.test(i.message)));
  });

  test("--require-decided reads status like the parser does", () => {
    write("0001-a.md", 'status: "Proposed"\ndate: 2026-01-01');
    write("0002-b.md", `${ACCEPTED}\n# status: proposed (an example in a comment)`);
    write("0003-c.md", "status: [proposed]\ndate: 2026-01-01");
    const issues = validateAdrs(loadAdrs(dir), dir, { requireDecided: true });
    assert.ok(issues.some((i) => i.file === "0001-a.md" && i.message.includes("still 'proposed'")));
    assert.ok(!issues.some((i) => i.file === "0002-b.md"));
    assert.ok(issues.some((i) => i.file === "0003-c.md" && i.message.includes("single value")));
  });

  test("invalid globs are reported", () => {
    write("0001-a.md", `${ACCEPTED}\npaths: ["src/[z-a]*.ts"]`);
    assert.ok(validateAdrs(loadAdrs(dir), dir).some((i) => i.level === "warning" && /invalid character class/.test(i.message)));
    assert.ok(validateAdrs(loadAdrs(dir), dir, { strict: true }).some((i) => i.level === "error"));
  });
});

// ---------------------------------------------------------------------------
// workflow tests (bundled CLI + real git)
// ---------------------------------------------------------------------------

interface Ctx {
  tmp: string;
  remote: string;
  src: string;
  code: string;
  env: NodeJS.ProcessEnv;
  n: number;
}

describe("team workflow", () => {
  let ctx: Ctx;

  interface RunOpts {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    expect?: number | null;
  }

  const adrctl = (args: string[], opts: RunOpts = {}) => {
    const r = spawnSync(process.execPath, [BUNDLE, ...args], { cwd: opts.cwd ?? ctx.tmp, env: opts.env ?? ctx.env, encoding: "utf8" });
    const expect = opts.expect === undefined ? 0 : opts.expect;
    if (expect !== null && r.status !== expect) {
      assert.fail(`adrctl ${args.join(" ")} exited ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    }
    return r;
  };
  // JSON output is checked structurally by the assertions below.
  const jsn = (args: string[], opts: RunOpts = {}): any => JSON.parse(adrctl([...args, "--json"], opts).stdout);

  const adrctlAsync = (args: string[], env: NodeJS.ProcessEnv, cwd: string) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [BUNDLE, ...args], { cwd, env });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });

  const fill = (file: string, title: string, fm: Record<string, string> = {}): void => {
    const { lines: fmLines } = splitFrontMatter(fs.readFileSync(file, "utf8"));
    const head = setFrontMatter(`---\n${(fmLines ?? []).join("\n")}\n---\n`, fm);
    fs.writeFileSync(file, head + GOOD_BODY(title));
  };

  const tmpDir = (name: string): string => path.join(ctx.tmp, `${name}-${++ctx.n}`);

  /** Commit files straight onto the remote's main, as a merged PR would. */
  const publishOnMain = (files: Record<string, string | null>, msg = "publish"): void => {
    const clone = tmpDir("pub");
    git(["clone", "--quiet", ctx.remote, clone], ctx.tmp);
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(clone, rel);
      if (content === null) fs.rmSync(p);
      else {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
      }
    }
    git(["add", "-A"], clone);
    git(["commit", "--quiet", "-m", msg], clone);
    git(["push", "--quiet", "origin", "main"], clone);
  };

  const mergeBranch = (branch: string, opts: { squash?: boolean; deleteBranch?: boolean } = {}): void => {
    const clone = tmpDir("merge");
    git(["clone", "--quiet", ctx.remote, clone], ctx.tmp);
    if (opts.squash) {
      git(["merge", "--quiet", "--squash", `origin/${branch}`], clone);
      git(["commit", "--quiet", "-m", `squash ${branch}`], clone);
    } else {
      git(["merge", "--quiet", "--no-ff", "-m", "merge", `origin/${branch}`], clone);
    }
    git(["push", "--quiet", "origin", "main"], clone);
    if (opts.deleteBranch) git(["push", "--quiet", "origin", "--delete", branch], clone);
  };

  const makeCodeRepo = (name: string, origin: string): string => {
    const code = path.join(ctx.tmp, name);
    fs.mkdirSync(path.join(code, "src", "db"), { recursive: true });
    git(["init", "--quiet", "-b", "main"], code);
    git(["remote", "add", "origin", origin], code);
    fs.writeFileSync(path.join(code, "src", "db", "schema.sql"), "create table t();\n");
    fs.writeFileSync(path.join(code, "README.md"), "hi\n");
    git(["add", "-A"], code);
    git(["commit", "--quiet", "-m", "init"], code);
    adrctl(["connect", ctx.remote], { cwd: code });
    return code;
  };

  /** A repository that keeps its own ADRs in docs/adr (local mode). */
  const localRepo = (files: Record<string, string>, config = '{"dir": "docs/adr"}'): string => {
    const repo = tmpDir("local");
    fs.mkdirSync(repo, { recursive: true });
    git(["init", "--quiet", "-b", "main"], repo);
    fs.writeFileSync(path.join(repo, ".adr.json"), config);
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), content);
    }
    git(["add", "-A"], repo);
    git(["commit", "--quiet", "-m", "init"], repo);
    return repo;
  };

  /** Create, fill and push a proposal from the code repo; returns new + submit output. */
  const propose = (title: string, opts: RunOpts = {}) => {
    const p = jsn(["new", title], { cwd: ctx.code, ...opts });
    fill(p.file, title);
    const s = jsn(["-C", p.worktree, "submit", "--no-pr"], opts);
    return { ...p, branch: s.branch as string, submitted: s };
  };

  beforeEach(() => {
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "adrctl-test-")));
    const env: NodeJS.ProcessEnv = { ...BASE_ENV, ADRCTL_CACHE: path.join(tmp, "cache-a") };
    const remote = path.join(tmp, "remote.git");
    git(["init", "--quiet", "--bare", "-b", "main", remote], tmp);
    ctx = { tmp, remote, src: path.join(tmp, "adr-src"), code: "", env, n: 0 };
    // Scaffold and publish the ADR repository.
    adrctl(["init", ctx.src]);
    assert.ok(exists(path.join(ctx.src, "tools", "adrctl.mjs")), "init vendors the CLI");
    git(["add", "-A"], ctx.src);
    git(["commit", "--quiet", "-m", "init"], ctx.src);
    git(["remote", "add", "origin", remote], ctx.src);
    git(["push", "--quiet", "-u", "origin", "main"], ctx.src);
    ctx.code = makeCodeRepo("code-a", "git@example.com:acme/payments-service.git");
  });

  afterEach(() => {
    fs.rmSync(ctx.tmp, { recursive: true, force: true, maxRetries: 5 });
  });

  test("full team workflow", () => {
    const listed = jsn(["list"], { cwd: ctx.code });
    assert.deepEqual(listed.map((a: { id: string }) => a.id), ["ADR-0001"]);
    adrctl(["validate", "--strict"], { cwd: ctx.code });

    // Agent A and agent B (separate machines/caches) both start a proposal.
    const a = jsn(
      ["new", "Use PostgreSQL for transactional data", "--tags", "database,persistence", "--paths", "src/db/**,*.sql", "--repos", "payments-*"],
      { cwd: ctx.code },
    );
    assert.equal(a.id, "ADR-0002");
    assert.ok(exists(a.file));
    assert.ok(path.basename(a.worktree).length <= 28, "worktree paths stay short");

    // A failed `new` (unknown --supersedes target) leaves no worktree or branch behind.
    const before = fs.readdirSync(path.dirname(a.worktree)).sort();
    adrctl(["new", "Doomed", "--supersedes", "ADR-0999"], { cwd: ctx.code, expect: 2 });
    assert.deepEqual(fs.readdirSync(path.dirname(a.worktree)).sort(), before);

    const envB = { ...ctx.env, ADRCTL_CACHE: path.join(ctx.tmp, "cache-b") };
    const codeB = path.join(ctx.tmp, "code-b");
    fs.cpSync(ctx.code, codeB, { recursive: true });
    const b = jsn(["new", "Use Kafka for domain events", "--tags", "messaging"], { cwd: codeB, env: envB });
    assert.equal(b.id, "ADR-0002"); // A has not pushed yet, so B cannot know

    fill(a.file, "Use PostgreSQL for transactional data");
    fill(b.file, "Use Kafka for domain events");

    const sa = jsn(["-C", a.worktree, "submit", "--no-pr"]);
    assert.equal(sa.pushed, true);
    assert.deepEqual(sa.renumbered, []);

    // B submits second and is renumbered automatically.
    const sb = jsn(["-C", b.worktree, "submit", "--no-pr"], { env: envB });
    assert.deepEqual(sb.renumbered, [["ADR-0002", "ADR-0003"]]);
    assert.equal(sb.branch, "adr/0003-use-kafka-for-domain-events");
    assert.ok(exists(path.join(b.worktree, "decisions", "0003-use-kafka-for-domain-events.md")));

    // Both proposals are visible as pending to everyone.
    const pending = jsn(["pending"], { cwd: ctx.code });
    assert.deepEqual(pending.map((p: { id: string }) => p.id).sort(), ["ADR-0002", "ADR-0003"]);

    // A's proposal is accepted in its worktree, re-submitted and merged.
    const st = jsn(["-C", a.worktree, "status", "ADR-0002", "accepted", "--decision-makers", "alice"]);
    assert.equal(st.branch, null); // edited in place
    adrctl(["-C", a.worktree, "validate", "--strict"]);
    jsn(["-C", a.worktree, "submit", "--no-pr"]);
    mergeBranch("adr/0002-use-postgresql-for-transactional-data");

    // Relevance from the code repository.
    let rel = jsn(["relevant", "--refresh", "src/db/schema.sql", "README.md"], { cwd: ctx.code });
    const tiers = Object.fromEntries(rel.results.map((r: { id: string; tier: string }) => [r.id, r.tier]));
    assert.deepEqual(tiers, { "ADR-0002": "path", "ADR-0001": "global" });
    assert.deepEqual(rel.results[0].matched_files, ["src/db/schema.sql"]);
    const other = jsn(["relevant", "src/db/schema.sql", "--project", "billing"], { cwd: ctx.code });
    assert.deepEqual(other.results.map((r: { id: string }) => r.id), ["ADR-0001"]);
    const whole = jsn(["relevant", "--no-global"], { cwd: ctx.code });
    assert.deepEqual(whole.results.map((r: { id: string; tier: string }) => [r.id, r.tier]), [["ADR-0002", "scoped"]]);
    const md = adrctl(["relevant", "src/db/schema.sql", "--format", "markdown"], { cwd: ctx.code }).stdout;
    assert.ok(md.includes("| ADR-0002 |"));
    const abs = jsn(["relevant", path.join(ctx.code, "src", "db", "schema.sql"), "--no-global"], { cwd: ctx.code });
    assert.deepEqual(abs.files, ["src/db/schema.sql"], "absolute paths are made repo-relative");

    // --diff picks up committed and uncommitted changes.
    git(["checkout", "--quiet", "-b", "feature"], ctx.code);
    fs.writeFileSync(path.join(ctx.code, "src", "db", "new.sql"), "x\n");
    rel = jsn(["relevant", "--diff", "main", "--no-global"], { cwd: ctx.code });
    assert.deepEqual(rel.results[0].matched_files, ["src/db/new.sql"]);

    // Search.
    const found = jsn(["search", "postgres", "database"], { cwd: ctx.code });
    assert.equal(found[0].id, "ADR-0002");

    // Status change from the code repo creates its own worktree + branch.
    const dep = jsn(["status", "1", "deprecated"], { cwd: ctx.code });
    assert.equal(dep.branch, "adr/update-0001-deprecated");
    assert.ok(fs.readFileSync(dep.touched[0], "utf8").includes("status: deprecated"));

    // Generic edit worktree for metadata fixes.
    const wt = jsn(["worktree", "fix 0002 scope"], { cwd: ctx.code });
    assert.equal(wt.branch, "adr/update-fix-0002-scope");
    assert.ok(exists(path.join(wt.adr_dir, "0002-use-postgresql-for-transactional-data.md")));

    // Supersession: the proposal marks the old ADR; validation blocks until accepted.
    const sup = jsn(["new", "Use CockroachDB for transactional data", "--supersedes", "ADR-0002"], { cwd: ctx.code });
    assert.equal(sup.id, "ADR-0004"); // 0003 is claimed by B's branch
    const old = path.join(sup.worktree, "decisions", "0002-use-postgresql-for-transactional-data.md");
    assert.ok(fs.readFileSync(old, "utf8").includes("superseded-by: ADR-0004"));
    const v = jsn(["-C", sup.worktree, "validate"], { expect: 1 });
    assert.ok(v.issues.some((i: { message: string }) => i.message.includes("must be accepted before")));
    fill(sup.file, "Use CockroachDB for transactional data");
    jsn(["-C", sup.worktree, "status", "4", "accepted", "--decision-makers", "bob"]);
    const v2 = jsn(["-C", sup.worktree, "validate", "--strict"]);
    assert.equal(v2.errors, 0, JSON.stringify(v2.issues));

    // Index generation in a worktree.
    adrctl(["-C", sup.worktree, "index"]);
    const index = fs.readFileSync(path.join(sup.worktree, "decisions", "README.md"), "utf8");
    assert.ok(index.includes("superseded by [ADR-0004](0004-use-cockroachdb-for-transactional-data.md)"));
    adrctl(["-C", sup.worktree, "index", "--check"]);

    // Cleanup removes the merged worktree only.
    const cleaned = jsn(["cleanup"], { cwd: ctx.code });
    assert.deepEqual(cleaned.removed.map((r: { branch: string }) => r.branch), ["adr/0002-use-postgresql-for-transactional-data"]);
    assert.ok(!exists(a.worktree));
  });

  test("first use from several processes at once clones once and reads complete data", async () => {
    publishOnMain(
      Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [`decisions/${String(i + 2).padStart(4, "0")}-bulk-${i}.md`, adrText(`Bulk ${i}`, ACCEPTED)]),
      ),
    );
    const env = { ...ctx.env, ADRCTL_CACHE: path.join(ctx.tmp, "cache-fresh") };
    const runs = await Promise.all(
      [["list", "--json"], ["search", "bulk", "--json"], ["relevant", "--json"], ["list", "--json"], ["pending", "--json"]].map((a) =>
        adrctlAsync(a, env, ctx.code),
      ),
    );
    for (const r of runs) assert.equal(r.status, 0, r.stderr);
    for (const r of [runs[0]!, runs[3]!]) assert.equal(JSON.parse(r.stdout).length, 31, "complete list");
    const clones = runs.reduce((n, r) => n + (r.stderr.match(/cloning/g) ?? []).length, 0);
    assert.equal(clones, 1, "exactly one process cloned");
  });

  test("a dirty cache heals itself without losing anything", () => {
    jsn(["list"], { cwd: ctx.code }); // clone
    const root = jsn(["where"], { cwd: ctx.code }).root;
    fs.writeFileSync(path.join(root, "decisions", "README.md"), "a local edit\n");
    fs.writeFileSync(path.join(root, "Thumbs.db"), "junk");
    publishOnMain({ "decisions/0002-published-later.md": adrText("Published later", ACCEPTED) });
    const listed = jsn(["list", "--refresh"], { cwd: ctx.code }).map((a: { id: string }) => a.id);
    assert.deepEqual(listed, ["ADR-0001", "ADR-0002"]);
    assert.match(git(["stash", "list"], root), /adrctl: edits found in the cache/);

    // A commit made in the cache is kept on a backup branch, and reads still track origin.
    fs.writeFileSync(path.join(root, "decisions", "0099-local.md"), adrText("Local", ACCEPTED));
    git(["add", "-A"], root);
    git(["commit", "--quiet", "-m", "local"], root);
    publishOnMain({ "decisions/0003-third.md": adrText("Third", ACCEPTED) });
    const again = jsn(["list", "--refresh"], { cwd: ctx.code }).map((a: { id: string }) => a.id);
    assert.deepEqual(again, ["ADR-0001", "ADR-0002", "ADR-0003"]);
    assert.match(git(["branch", "--list", "adrctl-backup/*"], root), /adrctl-backup\//);

    // Commands that would write into the cache refuse.
    assert.match(adrctl(["index"], { cwd: ctx.code, expect: 2 }).stderr, /writes into the ADR repository/);
    assert.match(adrctl(["new", "X", "--no-worktree"], { cwd: ctx.code, expect: 2 }).stderr, /private cache/);
  });

  test("untracked files count even with status.showUntrackedFiles=no", () => {
    const cfg = path.join(ctx.tmp, "gitconfig-hidden-untracked");
    fs.writeFileSync(cfg, "[status]\n\tshowUntrackedFiles = no\n");
    const env = { ...ctx.env, GIT_CONFIG_GLOBAL: cfg };
    const p = jsn(["new", "Hidden draft"], { cwd: ctx.code, env });
    fill(p.file, "Hidden draft");
    const s = jsn(["-C", p.worktree, "submit", "--no-pr"], { env });
    assert.equal(s.pushed, true);
    assert.deepEqual(s.adrs, ["ADR-0002"]);
    mergeBranch(s.branch);
    const draft = path.join(p.worktree, "decisions", "0003-next-idea.md");
    fs.writeFileSync(draft, "draft\n");
    const c = jsn(["cleanup"], { cwd: ctx.code, env });
    assert.deepEqual(c.removed, []);
    assert.match(c.kept[0].reason, /uncommitted/);
    assert.ok(exists(draft));
  });

  test("the repository location comes from the highest-precedence source", () => {
    const userCfg = path.join(ctx.tmp, "user-config.json");
    fs.writeFileSync(userCfg, JSON.stringify({ path: ctx.src }));
    const env = { ...ctx.env, ADRCTL_CONFIG: userCfg };
    const w = jsn(["where"], { cwd: ctx.code, env });
    assert.equal(w.mode, "shared-cache", "the project's repo beats a user-level path");
    assert.equal(w.repo, fs.realpathSync.native(ctx.remote));
    const viaEnv = jsn(["where"], { cwd: ctx.code, env: { ...env, ADRCTL_PATH: ctx.src } });
    assert.equal(viaEnv.mode, "shared-path");
    assert.equal(viaEnv.repo, null);
    const viaCli = jsn(["where", "--repo", ctx.remote], { cwd: ctx.code, env: { ...env, ADRCTL_PATH: ctx.src } });
    assert.equal(viaCli.mode, "shared-cache", "--repo beats ADRCTL_PATH");
    const elsewhere = tmpDir("plain");
    fs.mkdirSync(elsewhere);
    assert.equal(jsn(["where"], { cwd: elsewhere, env }).mode, "shared-path", "user config applies without .adr.json");
  });

  test("re-submitting a squash-merged proposal does not duplicate it", () => {
    const p = propose("Squashed decision");
    mergeBranch(p.branch, { squash: true, deleteBranch: true });
    const r = adrctl(["-C", p.worktree, "submit", "--no-pr"], { expect: 2 });
    assert.match(r.stderr, /already merged/);
    assert.equal(git(["rev-parse", "--abbrev-ref", "HEAD"], p.worktree), p.branch, "not renumbered");
    assert.equal(git(["ls-remote", "--heads", ctx.remote, "adr/*"], ctx.tmp), "", "nothing pushed");
  });

  test("squash-merged proposals stay merged after main edits them; cleanup is safe", () => {
    const squashed = propose("Squash merged decision");
    const closed = propose("Closed decision");
    // Follow-up commit that was never pushed, then the PR is closed and the branch deleted.
    fs.appendFileSync(closed.file, "\nmore\n");
    jsn(["-C", closed.worktree, "submit", "--no-push"]);
    git(["push", "--quiet", ctx.remote, "--delete", closed.branch], ctx.src);
    mergeBranch(squashed.branch, { squash: true });
    // Later, the merged ADR is edited on main (deprecated, typo fix, ...).
    const file = "decisions/0002-squash-merged-decision.md";
    publishOnMain({ [file]: adrText("Squash merged decision", "status: deprecated\ndate: 2026-02-02\ndecision-makers: [x]") });

    assert.deepEqual(jsn(["pending"], { cwd: ctx.code }), [], "neither merged nor closed proposals are pending");
    const root = jsn(["where"], { cwd: ctx.code }).root;
    git(["worktree", "lock", squashed.worktree], root);
    let result = jsn(["cleanup"], { cwd: ctx.code });
    assert.deepEqual(result.removed, []);
    let kept = Object.fromEntries(result.kept.map((k: { branch: string; reason: string }) => [k.branch, k.reason]));
    assert.match(kept[squashed.branch], /could not remove/, "a failed removal is not reported as removed");
    git(["worktree", "unlock", squashed.worktree], root);
    result = jsn(["cleanup"], { cwd: ctx.code });
    assert.deepEqual(result.removed.map((r: { branch: string }) => r.branch), [squashed.branch]);
    kept = Object.fromEntries(result.kept.map((k: { branch: string; reason: string }) => [k.branch, k.reason]));
    assert.match(kept[closed.branch], /without merging/);
    assert.ok(exists(closed.worktree));
  });

  test("pending and squash detection work when the ADR root is below the git toplevel", () => {
    const mono = tmpDir("mono");
    const remote = tmpDir("mono-remote") + ".git";
    git(["init", "--quiet", "--bare", "-b", "main", remote], ctx.tmp);
    fs.mkdirSync(path.join(mono, "arch", "decisions"), { recursive: true });
    git(["init", "--quiet", "-b", "main"], mono);
    git(["remote", "add", "origin", remote], mono);
    fs.writeFileSync(path.join(mono, "arch", ".adr.json"), '{"dir": "decisions"}');
    fs.writeFileSync(path.join(mono, "arch", "decisions", "0001-first.md"), adrText("First", ACCEPTED));
    git(["add", "-A"], mono);
    git(["commit", "--quiet", "-m", "init"], mono);
    git(["push", "--quiet", "-u", "origin", "main"], mono);
    git(["checkout", "--quiet", "-b", "adr/0002-nested"], mono);
    fs.writeFileSync(path.join(mono, "arch", "decisions", "0002-nested.md"), adrText("Nested", "status: proposed\ndate: 2026-01-01"));
    git(["add", "-A"], mono);
    git(["commit", "--quiet", "-m", "propose"], mono);
    git(["push", "--quiet", "-u", "origin", "adr/0002-nested"], mono);
    git(["checkout", "--quiet", "main"], mono);
    const arch = path.join(mono, "arch");
    const pending = jsn(["pending"], { cwd: arch });
    assert.deepEqual(pending.map((p: { id: string; title: string }) => [p.id, p.title]), [["ADR-0002", "Nested"]]);
    git(["merge", "--quiet", "--squash", "adr/0002-nested"], mono);
    git(["commit", "--quiet", "-m", "squash"], mono);
    git(["push", "--quiet", "origin", "main"], mono);
    assert.deepEqual(jsn(["pending"], { cwd: arch }), []);
  });

  test("another machine reopens a proposal with checkout, keeping custom branch and dir", () => {
    // ADR repo on `trunk`, ADRs in `records/`, and no .adr.json of its own.
    const remote = path.join(ctx.tmp, "custom.git");
    git(["init", "--quiet", "--bare", "-b", "trunk", remote], ctx.tmp);
    const src = path.join(ctx.tmp, "custom-src");
    fs.mkdirSync(path.join(src, "records"), { recursive: true });
    git(["init", "--quiet", "-b", "trunk"], src);
    fs.writeFileSync(path.join(src, "records", "0001-first.md"), adrText("First", ACCEPTED));
    git(["add", "-A"], src);
    git(["commit", "--quiet", "-m", "init"], src);
    git(["push", "--quiet", remote, "trunk"], src);
    const code = path.join(ctx.tmp, "custom-code");
    fs.mkdirSync(code);
    git(["init", "--quiet", "-b", "main"], code);
    fs.writeFileSync(path.join(code, ".adr.json"), JSON.stringify({ repo: remote, branch: "trunk", dir: "records" }));
    const p = jsn(["new", "Second"], { cwd: code });
    assert.equal(p.id, "ADR-0002");
    const where = jsn(["-C", p.worktree, "where"]);
    assert.equal(where.branch, "trunk");
    assert.equal(path.basename(where.adr_dir), "records");
    fill(p.file, "Second");
    assert.equal(jsn(["-C", p.worktree, "submit", "--no-pr"]).pushed, true);
    assert.deepEqual(jsn(["pending"], { cwd: code }).map((x: { id: string }) => x.id), ["ADR-0002"]);

    // Machine B: fresh cache, reopens the proposal and pushes a fix to the same branch.
    const envB = { ...ctx.env, ADRCTL_CACHE: path.join(ctx.tmp, "cache-b") };
    adrctl(["checkout", "ADR-0009"], { cwd: code, env: envB, expect: 2 });
    const co = jsn(["checkout", "ADR-0002"], { cwd: code, env: envB });
    assert.equal(co.branch, "adr/0002-second");
    const whereB = jsn(["-C", co.worktree, "where"], { env: envB });
    assert.equal(whereB.branch, "trunk");
    assert.equal(path.basename(whereB.adr_dir), "records");
    fs.appendFileSync(path.join(co.worktree, "records", "0002-second.md"), "\nReview fix.\n");
    const s = jsn(["-C", co.worktree, "submit", "--no-pr"], { env: envB });
    assert.deepEqual([s.pushed, s.branch, s.renumbered], [true, "adr/0002-second", []]);
    assert.equal(jsn(["checkout", "adr/0002-second"], { cwd: code, env: envB }).existing, true);
  });

  test("ADRs added on any branch claim their numbers", () => {
    const wt = jsn(["worktree", "add two"], { cwd: ctx.code });
    const inner = jsn(["-C", wt.worktree, "new", "Extra decision", "--no-worktree"]);
    assert.equal(inner.id, "ADR-0002");
    fill(inner.file, "Extra decision");
    jsn(["-C", wt.worktree, "submit", "--no-pr"]);
    // Another machine allocates past ADR-0002, although no branch is named adr/0002-*.
    const envB = { ...ctx.env, ADRCTL_CACHE: path.join(ctx.tmp, "cache-b") };
    assert.equal(jsn(["new", "Other decision"], { cwd: ctx.code, env: envB }).id, "ADR-0003");
  });

  test("submit --offline commits without touching the remote", () => {
    const p = jsn(["new", "Offline decision"], { cwd: ctx.code });
    fill(p.file, "Offline decision");
    const s = jsn(["-C", p.worktree, "submit"], { env: { ...ctx.env, ADRCTL_OFFLINE: "1" } });
    assert.deepEqual([s.pushed, s.offline], [false, true]);
    assert.equal(git(["ls-remote", "--heads", ctx.remote, "adr/*"], ctx.tmp), "");
  });

  test("where --check and connect report an unreachable remote", () => {
    jsn(["list"], { cwd: ctx.code }); // populate the cache
    fs.renameSync(ctx.remote, ctx.remote + ".moved");
    const w = adrctl(["where", "--check", "--json"], { cwd: ctx.code, expect: 1 });
    const info = JSON.parse(w.stdout);
    assert.equal(info.remote_ok, false);
    assert.ok(info.error);
    const code2 = tmpDir("code-unreachable");
    fs.mkdirSync(code2);
    git(["init", "--quiet", "-b", "main"], code2);
    const c = adrctl(["connect", path.join(ctx.tmp, "nope.git"), "--json"], { cwd: code2, expect: 1 });
    assert.equal(JSON.parse(c.stdout).connected, false);
  });

  test("connect detects the remote's default branch", () => {
    const master = path.join(ctx.tmp, "master.git");
    git(["init", "--quiet", "--bare", "-b", "master", master], ctx.tmp);
    git(["push", "--quiet", master, "main:master"], ctx.src);
    const code2 = tmpDir("code-master");
    fs.mkdirSync(code2);
    git(["init", "--quiet", "-b", "main"], code2);
    const c = jsn(["connect", master], { cwd: code2 });
    assert.deepEqual([c.branch, c.connected], ["master", true]);
    assert.equal(jsn(["list"], { cwd: code2 }).length, 1);
  });

  test("relevant --diff sees non-ASCII names, both sides of a move, and nested roots", () => {
    const repo = localRepo({
      "docs/adr/0001-db.md": adrText("Database access", `${ACCEPTED}\npaths: ["src/db/**"]`),
      "src/db/schema.sql": "x\n",
      "svc/.adr.json": '{"dir": "docs/adr"}',
      "svc/docs/adr/0001-svc.md": adrText("Service DB", `${ACCEPTED}\npaths: ["src/db/**"]`),
    });
    git(["checkout", "--quiet", "-b", "feature"], repo);
    fs.writeFileSync(path.join(repo, "src", "db", "café.sql"), "x\n");
    fs.mkdirSync(path.join(repo, "src", "api"));
    git(["add", "-A"], repo);
    git(["commit", "--quiet", "-m", "add"], repo);
    git(["mv", "src/db/schema.sql", "src/api/schema.sql"], repo);
    git(["commit", "--quiet", "-m", "move"], repo);
    const rel = jsn(["relevant", "--diff", "main"], { cwd: repo });
    assert.deepEqual(rel.results.find((r: { id: string }) => r.id === "ADR-0001").matched_files, ["src/db/café.sql", "src/db/schema.sql"]);
    fs.mkdirSync(path.join(repo, "svc", "src", "db"), { recursive: true });
    fs.writeFileSync(path.join(repo, "svc", "src", "db", "x.sql"), "x\n");
    git(["add", "-A"], repo);
    git(["commit", "--quiet", "-m", "svc"], repo);
    const nested = jsn(["relevant", "--diff", "main"], { cwd: path.join(repo, "svc") });
    assert.deepEqual(nested.results.find((r: { id: string }) => r.id === "ADR-0001").matched_files, ["src/db/x.sql"]);
  });

  test("an invalid glob in an accepted ADR does not break relevant", () => {
    const repo = localRepo({
      "docs/adr/0001-odd.md": adrText("Odd globs", `${ACCEPTED}\nrepos: ["svc-[z-a]", "*"]\npaths: ["src/[z-a]*.ts"]`),
    });
    const rel = jsn(["relevant", "src/b.ts"], { cwd: repo });
    assert.deepEqual(rel.results, []);
    adrctl(["validate", "--strict"], { cwd: repo, expect: 1 });
  });

  test("local mode: renumber, duplicates by file name, supersession lifecycle", () => {
    const repo = localRepo({ "docs/adr/0001-base.md": adrText("Base", ACCEPTED) });
    const two = jsn(["new", "Second decision", "--related", "1"], { cwd: repo });
    assert.equal(two.branch, null);
    assert.equal(jsn(["renumber", "1", "7"], { cwd: repo }).new, "ADR-0007");
    assert.deepEqual(frontMatter(two.file)["related"], ["ADR-0007"]);
    assert.equal(jsn(["validate"], { cwd: repo }).errors, 0);

    // Two files share a number: renumber by file name; other references are left alone.
    const adr = path.join(repo, "docs", "adr");
    fs.writeFileSync(path.join(adr, "0002-dup.md"), adrText("Dup", ACCEPTED));
    fs.writeFileSync(path.join(adr, "0003-refers.md"), adrText("Refers", `${ACCEPTED}\nrelated: [ADR-0002]`));
    assert.match(adrctl(["renumber", "2"], { cwd: repo, expect: 2 }).stderr, /ambiguous.*pass the file name/);
    const r = jsn(["renumber", "docs/adr/0002-dup.md"], { cwd: repo });
    assert.deepEqual([r.old, r.new], ["ADR-0002", "ADR-0008"]);
    assert.deepEqual(frontMatter(path.join(adr, "0003-refers.md"))["related"], ["ADR-0002"]);
    assert.ok(!jsn(["validate"], { cwd: repo }).issues.some((i: { message: string }) => /duplicate/.test(i.message)));

    // A rejected superseding proposal restores what it would have replaced.
    const sup = jsn(["new", "Replacement", "--supersedes", "7"], { cwd: repo });
    const base = path.join(adr, "0007-base.md");
    assert.equal(frontMatter(base)["status"], "superseded");
    const rej = jsn(["status", sup.id, "rejected"], { cwd: repo });
    assert.match(rej.notes.join("\n"), /Restored ADR-0007 to accepted/);
    assert.deepEqual([frontMatter(base)["status"], frontMatter(base)["superseded-by"]], ["accepted", null]);
    assert.equal(jsn(["validate"], { cwd: repo }).errors, 0);

    // superseded-by accumulates; any other status clears it.
    jsn(["status", "7", "superseded", "--superseded-by", "2"], { cwd: repo });
    jsn(["status", "7", "superseded", "--superseded-by", "3"], { cwd: repo });
    assert.deepEqual(frontMatter(base)["superseded-by"], ["ADR-0002", "ADR-0003"]);
    jsn(["status", "7", "deprecated"], { cwd: repo });
    assert.equal(frontMatter(base)["superseded-by"], null);
  });

  test("index: missing end marker, --output links", () => {
    const repo = localRepo({ "docs/adr/0001-base.md": adrText("Base", ACCEPTED) });
    const out = jsn(["index", "--output", "INDEX.md"], { cwd: repo });
    assert.ok(fs.readFileSync(out.file, "utf8").includes("[ADR-0001](docs/adr/0001-base.md)"));
    const readme = path.join(repo, "docs", "adr", "README.md");
    const broken = "# ADRs\n\n<!-- adrctl:index:start -->\nold table\n\nHand-written notes.\n";
    fs.writeFileSync(readme, broken);
    assert.match(adrctl(["index"], { cwd: repo, expect: 2 }).stderr, /restore exactly one pair/);
    assert.equal(fs.readFileSync(readme, "utf8"), broken, "nothing deleted");
  });

  test("CRLF files keep their line endings when edited", () => {
    const repo = localRepo({}, '{"dir": "decisions"}');
    const one = jsn(["new", "Windows decision"], { cwd: repo });
    fs.writeFileSync(one.file, fs.readFileSync(one.file, "utf8").replace(/\n/g, "\r\n"));
    jsn(["status", "1", "rejected"], { cwd: repo });
    const text = fs.readFileSync(one.file, "utf8");
    assert.ok(text.includes("status: rejected  # proposed"), "inline comment kept");
    assert.equal(text.split("\r\n").length - 1, text.split("\n").length - 1, "all line endings are CRLF");
  });

  test("argument and path handling", () => {
    const repo = localRepo({ "docs/adr/0001-base.md": adrText("Base", ACCEPTED) }, '{"dir": "docs\\\\adr\\\\"}');
    const made = jsn(["new", "Backslash dir"], { cwd: repo });
    assert.ok(made.file.endsWith(path.join("docs", "adr", "0002-backslash-dir.md")));
    assert.match(adrctl(["new", "Zero", "--number", "0"], { cwd: repo, expect: 2 }).stderr, /must be 1 or more/);
    assert.match(adrctl(["validate", "docs/adr/0001-bsae.md"], { cwd: repo, expect: 2 }).stderr, /not found/);
    assert.match(adrctl(["validate", "README.md"], { cwd: repo, expect: 2 }).stderr, /not a file in the ADR directory/);
    assert.equal(jsn(["validate", "docs/adr/0001-base.md"], { cwd: repo }).errors, 0);
    const init = jsn(["-C", ctx.tmp, "init", "relative-target"]);
    assert.equal(init.path, path.join(ctx.tmp, "relative-target"));
    const rel = jsn(["where"], { cwd: ctx.code, env: { ...ctx.env, ADRCTL_CACHE: "relcache" } });
    assert.equal(rel.cache, path.join(ctx.code, "relcache"));
    assert.match(adrctl(["status", "1"], { cwd: repo, expect: 2 }).stderr, /missing argument STATUS/);
  });

  test("errors are friendly", () => {
    const bad = adrctl(["show", "ADR-0042"], { cwd: ctx.code, expect: 2 });
    assert.match(bad.stderr, /ADR-0042 not found/);
    const nowhere = tmpDir("nowhere");
    fs.mkdirSync(nowhere);
    assert.match(adrctl(["list"], { cwd: nowhere, expect: 2 }).stderr, /adrctl connect/);
    assert.match(adrctl(["list", "--bogus"], { cwd: nowhere, expect: 2 }).stderr, /unrecognized option '--bogus'/);
  });

  test("submit opens a pull request only when none is open", { skip: process.platform === "win32" && "needs a shell-script gh" }, () => {
    const bin = tmpDir("bin");
    fs.mkdirSync(bin);
    const log = path.join(ctx.tmp, "gh.log");
    fs.writeFileSync(
      path.join(bin, "gh"),
      `#!/bin/sh\necho "$*" >> "${log}"\ncase "$1 $2" in\n  "pr list") exit 0 ;;\n  "pr create") echo "https://example.com/pull/7" ;;\nesac\n`,
    );
    fs.chmodSync(path.join(bin, "gh"), 0o755);
    const env = { ...ctx.env, PATH: `${bin}${path.delimiter}${ctx.env["PATH"]}` };
    const p = jsn(["new", "With a PR"], { cwd: ctx.code, env });
    fill(p.file, "With a PR");
    const s = jsn(["-C", p.worktree, "submit"], { env });
    assert.equal(s.pr, "https://example.com/pull/7");
    const calls = fs.readFileSync(log, "utf8");
    assert.match(calls, /pr list --head adr\/0002-with-a-pr --state open/);
    assert.match(calls, /pr create --base main --head adr\/0002-with-a-pr/);
  });

  describe("workflow templates", () => {
    const bash = bashPath();
    const runScript = (script: string, cwd: string, env: NodeJS.ProcessEnv = {}) =>
      spawnSync(bash!, ["-e", "-o", "pipefail", "-c", script], { cwd, env: { ...ctx.env, ...env }, encoding: "utf8" });

    test("the decision gate uses adrctl's parser", { skip: !bash && "bash not found" }, () => {
      const script = workflowScript(path.join(TEMPLATES, "adr-repo", ".github", "workflows", "adr-validate.yml"), "Fail while any changed ADR is still proposed");
      const clone = tmpDir("gate");
      git(["clone", "--quiet", ctx.remote, clone], ctx.tmp);
      git(["checkout", "--quiet", "-b", "pr"], clone);
      assert.equal(runScript(script, clone, { BASE_REF: "main" }).status, 0, "no ADR changes: passes");
      const file = path.join(clone, "decisions", "0002-quoted.md");
      fs.writeFileSync(file, adrText("Quoted", 'status: "proposed"\ndate: 2026-01-01'));
      git(["add", "-A"], clone);
      git(["commit", "--quiet", "-m", "propose"], clone);
      const blocked = runScript(script, clone, { BASE_REF: "main" });
      assert.notEqual(blocked.status, 0);
      assert.match(blocked.stdout + blocked.stderr, /still 'proposed'/);
      fs.writeFileSync(file, adrText("Quoted", `${ACCEPTED}\n# status: proposed (example)`));
      git(["commit", "--quiet", "-am", "accept"], clone);
      const passed = runScript(script, clone, { BASE_REF: "main" });
      assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    });

    test("the index job commits a README it had to create", { skip: !bash && "bash not found" }, () => {
      const script = workflowScript(path.join(TEMPLATES, "adr-repo", ".github", "workflows", "adr-index.yml"), "Regenerate and push the index");
      publishOnMain({ "decisions/README.md": null }, "drop index");
      const clone = tmpDir("index-job");
      git(["clone", "--quiet", ctx.remote, clone], ctx.tmp);
      const r = runScript(script, clone);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const tree = git(["--git-dir", ctx.remote, "ls-tree", "--name-only", "main", "decisions/"], ctx.tmp);
      assert.match(tree, /decisions\/README\.md/);
      const again = runScript(script, clone);
      assert.match(again.stdout, /index up to date/);
    });
  });
});
