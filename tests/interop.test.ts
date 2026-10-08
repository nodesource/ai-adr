// Interop tests: JSON-ADR export (validated against the real JSON-ADR v1 schema), decision
// packs (import / --list / --check / --dry-run, from files, directories and git), detection
// of other ADR tools, the CLAUDE.md/AGENTS.md decisions block, and compatibility details
// other tools depend on. Set ADRS_BIN to an adrs binary to also test against real adrs.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { staticDir, webUrl } from "../src/commands/agents.ts";
import { isTemplateResidue, itemHash, parseScope, readPack, type JsonAdr } from "../src/jsonadr.ts";
import { AdrError } from "../src/util.ts";
import { ACCEPTED, adrText, BASE_ENV, exists, FIXTURES, frontMatter, git, runAdrctl, tempDir } from "./helpers.ts";

type Validator = ((data: unknown) => boolean) & { errors?: unknown[] | null };

function schemaValidator(): Validator {
  const req = createRequire(import.meta.url);
  const Ajv2020 = req("ajv/dist/2020").default as new (opts: object) => { compile(schema: object): Validator };
  const addFormats = req("ajv-formats").default as (ajv: unknown) => void;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv.compile(JSON.parse(fs.readFileSync(path.join(FIXTURES, "json-adr-v1.schema.json"), "utf8")) as object);
}

// JSON output is checked structurally by the assertions below.
const jsn = (args: string[], cwd: string, env: NodeJS.ProcessEnv = BASE_ENV, expect = 0): any =>
  JSON.parse(runAdrctl([...args, "--json"], { cwd, env, expect }).stdout);

const OUTBOX = `---
number: 1
status: accepted
date: 2026-02-03
decision-makers: [alice, bob]
consulted: [security-team]
informed: [all-engineering]
tags: [messaging, events]
repos: ["payments-*"]
paths: ["src/events/**"]
supersedes: []
superseded-by:
related: [ADR-0002]
---

# Publish domain events through a transactional outbox

## Context and Problem Statement

Services need to publish domain events reliably.

## Decision Drivers

* Exactly-once delivery to consumers
* Operational simplicity

## Considered Options

* Transactional outbox
* Publish directly to the broker

## Decision Outcome

Chosen option: "Transactional outbox", because it survives broker outages.

### Consequences

* Good, because events are never lost
* Bad, because an extra relay process runs

### Confirmation

* Services write events to the outbox table in the same transaction as the state change.
* No direct broker client imports outside \`lib/events\`.

## Pros and Cons of the Options

### Transactional outbox

Write events to a table and relay them asynchronously.

* Good, because it is atomic with the state change
* Bad, because it adds latency

### Publish directly to the broker

* Good, because it is simple
* Bad, because events are lost while the broker is down

## Rollout

Migrate one service per sprint.

## More Information

See the event-sourcing guide.
`;

/** A repository keeping its own ADRs in docs/decisions, with the given files committed. */
function localRepo(root: string, name: string, files: Record<string, string>): string {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  git(["init", "--quiet", "-b", "main"], repo);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), content);
  }
  if (Object.keys(files).length) {
    git(["add", "-A"], repo);
    git(["commit", "--quiet", "-m", "init"], repo);
  }
  return repo;
}

describe("JSON-ADR reading", () => {
  test("accepts what adrs actually exports", () => {
    const pack = readPack(
      JSON.stringify({
        version: "1.0.0",
        tool: { name: "adrs", version: "0.12.1" },
        adrs: [
          { number: 1, title: "A", status: "Accepted", date: "2026-01-01", consequences: "free text", path: "C:\\abs\\0001-a.md" },
          { number: 2, title: "B", status: "Superseded by ADR-0003", date: "2026-01-01", tags: ["x", 3] },
        ],
      }),
      "/tmp/team-export.json",
    );
    assert.equal(pack.name, "team-export", "named after the file, not the exporting tool");
    assert.deepEqual(pack.items.map((i) => i.status), ["accepted", "superseded"]);
    assert.equal(pack.items[0]!.consequences, "free text");
    assert.deepEqual(pack.items[1]!.tags, ["x", "3"]);
    const single = readPack(JSON.stringify({ version: "1.0.0", adr: { number: 5, title: "One", status: "", date: "" } }), "/x/adr-pack/pack.json");
    assert.equal(single.name, "adr-pack", "a generic pack.json is named after its directory");
    assert.equal(single.items[0]!.status, "proposed");
    assert.throws(() => readPack('{"version": "2.0.0", "adrs": []}', "p.json"), /unsupported JSON-ADR version/);
    assert.throws(() => readPack('{"version": "1.0.0", "adrs": [{"title": "x"}]}', "p.json"), AdrError);
  });

  test("fingerprints cover content, not bookkeeping", () => {
    const base: JsonAdr = { number: 1, title: "T", status: "proposed", date: "2026-01-01", context: "c" };
    const h = itemHash(base);
    assert.equal(itemHash({ ...base, number: 9, status: "accepted", date: "2027-01-01", path: "x.md" }), h);
    assert.notEqual(itemHash({ ...base, context: "changed" }), h);
    assert.equal(itemHash({ context: "c", date: "x", title: "T", number: 2, status: "s" }), h, "key order is irrelevant");
  });

  test("scope sections and template residue", () => {
    assert.deepEqual(parseScope("- repos: payments-*, checkout\n- paths: `src/db/**`"), { repos: ["payments-*", "checkout"], paths: ["src/db/**"] });
    for (const residue of ['Chosen option: "", because .', "Good, because", "Bad, because", ""]) assert.ok(isTemplateResidue(residue));
    assert.ok(!isTemplateResidue("Good, because it is fast"));
  });
});

describe("export and import", () => {
  test("export is valid JSON-ADR and keeps options, rules, scope and custom sections", () => {
    const tmp = tempDir("adrctl-export-");
    const src = localRepo(tmp, "src", {
      "docs/decisions/0001-publish-domain-events-through-a-transactional-outbox.md": OUTBOX,
      "docs/decisions/0002-use-postgresql.md": adrText("Use PostgreSQL", `${ACCEPTED}\ntags: [database]`),
      "docs/decisions/0003-placeholder.md": runAdrctlTemplate(tmp),
    });
    const out = path.join(tmp, "export.json");
    runAdrctl(["export", "--output", out, "--name", "acme/decisions", "--base-url", "https://example.com/adrs/"], { cwd: src });
    const doc = JSON.parse(fs.readFileSync(out, "utf8"));
    const validate = schemaValidator();
    assert.ok(validate(doc), JSON.stringify(validate.errors, null, 2));
    assert.deepEqual(doc.repository, { name: "acme/decisions", adr_directory: "docs/decisions" });
    const outbox = doc.adrs[0];
    assert.equal(outbox.source_uri, "https://example.com/adrs/0001-publish-domain-events-through-a-transactional-outbox.md");
    assert.deepEqual(outbox.deciders, ["alice", "bob"]);
    assert.deepEqual(outbox.decision_drivers, ["Exactly-once delivery to consumers", "Operational simplicity"]);
    assert.deepEqual(outbox.considered_options[0], {
      name: "Transactional outbox",
      description: "Write events to a table and relay them asynchronously.",
      pros: ["it is atomic with the state change"],
      cons: ["it adds latency"],
    });
    assert.deepEqual(outbox.consequences, { positive: ["events are never lost"], negative: ["an extra relay process runs"] });
    assert.match(outbox.confirmation, /outbox table in the same transaction/);
    assert.deepEqual(outbox.links, [{ type: "relates-to", target: 2 }]);
    assert.deepEqual(Object.keys(outbox.custom_sections), ["Rollout", "More Information", "Scope"]);
    assert.equal(outbox.custom_sections.Scope, "- repos: payments-*\n- paths: src/events/**");
    // A fresh template exports no placeholder residue.
    const placeholder = doc.adrs[2];
    for (const key of ["context", "decision", "consequences", "confirmation", "considered_options", "decision_drivers"]) {
      assert.ok(!(key in placeholder), `${key} should be absent, got ${JSON.stringify(placeholder[key])}`);
    }
    // --status narrows; stdout works without --output.
    const accepted = JSON.parse(runAdrctl(["export", "--status", "accepted"], { cwd: src }).stdout);
    assert.deepEqual(accepted.adrs.map((a: { number: number }) => a.number), [1, 2]);
  });

  test("import round-trips a pack into another repository, once", () => {
    const tmp = tempDir("adrctl-import-");
    const src = localRepo(tmp, "src", {
      "docs/decisions/0001-publish-domain-events-through-a-transactional-outbox.md": OUTBOX,
      "docs/decisions/0002-use-postgresql.md": adrText("Use PostgreSQL", `${ACCEPTED}\ntags: [database]`),
    });
    const packFile = path.join(tmp, "team-pack.json");
    runAdrctl(["export", "--output", packFile, "--name", "acme/decisions"], { cwd: src });
    const dst = localRepo(tmp, "dst", { "docs/decisions/0001-existing.md": adrText("Existing", ACCEPTED) });

    const listed = jsn(["import", packFile, "--list"], dst);
    assert.equal(listed.pack.name, "acme/decisions");
    assert.deepEqual(listed.entries.map((e: { imported_as: string | null }) => e.imported_as), [null, null]);

    const dry = jsn(["import", packFile, "--dry-run"], dst);
    assert.equal(dry.would_import.length, 2);
    assert.equal(fs.readdirSync(path.join(dst, "docs", "decisions")).length, 1, "dry run writes nothing");

    const imported = jsn(["import", packFile], dst);
    assert.deepEqual(imported.imported.map((i: { id: string }) => i.id), ["ADR-0002", "ADR-0003"]);
    const outbox = imported.imported[0].file;
    const fm = frontMatter(outbox);
    assert.deepEqual(
      [fm["number"], fm["status"], fm["repos"], fm["paths"], fm["related"], fm["source-pack"]],
      ["2", "proposed", ["payments-*"], ["src/events/**"], ["ADR-0003"], "acme/decisions"],
    );
    assert.deepEqual(fm["decision-makers"], [], "the pack's deciders are not this team's");
    const text = fs.readFileSync(outbox, "utf8");
    for (const expected of [
      "* Transactional outbox",
      "### Publish directly to the broker",
      "* Good, because it is atomic with the state change",
      "* Services write events to the outbox table",
      "## Rollout",
      "See the event-sourcing guide.",
      "Imported with `adrctl import` from acme/decisions",
    ]) {
      assert.ok(text.includes(expected), `missing: ${expected}`);
    }
    assert.equal(jsn(["validate"], dst).errors, 0);

    // Idempotent, visible in --list, and current in --check.
    assert.deepEqual(jsn(["import", packFile], dst).imported, []);
    assert.deepEqual(jsn(["import", packFile, "--list"], dst).entries.map((e: { imported_as: string }) => e.imported_as), ["ADR-0002", "ADR-0003"]);
    assert.deepEqual(jsn(["import", packFile, "--check"], dst).results.map((r: { state: string }) => r.state), ["current", "current"]);

    // The pack changes one entry and drops the other: --check reports both and exits 1.
    const pack = JSON.parse(fs.readFileSync(packFile, "utf8"));
    pack.adrs[0].context = "Services must publish domain events reliably, now across regions.";
    pack.adrs.splice(1, 1);
    fs.writeFileSync(packFile, JSON.stringify(pack));
    const check = jsn(["import", packFile, "--check"], dst, BASE_ENV, 1);
    assert.deepEqual(check.results.map((r: { id: string; state: string }) => [r.id, r.state]), [["ADR-0002", "changed"], ["ADR-0003", "removed"]]);
  });

  test("selecting entries, and importing from a directory or a git ref into a shared ADR repo", () => {
    const tmp = tempDir("adrctl-packs-");
    const env = { ...BASE_ENV, ADRCTL_CACHE: path.join(tmp, "cache") };
    // A pack repository: adr-pack/pack.json, tagged v1, then changed on main.
    const packRepo = localRepo(tmp, "pack-repo", {});
    const pack = (titles: string[]) =>
      JSON.stringify({
        version: "1.0.0",
        tool: { name: "generator", version: "1" },
        repository: { name: "acme/baseline" },
        adrs: titles.map((t, i) => ({
          number: i + 1,
          title: t,
          status: "proposed",
          date: "2026-10-01",
          source_uri: `https://example.com/checklist#area.${t.toLowerCase().replace(/\W+/g, "-")}`,
          considered_options: [{ name: "Option A" }, { name: "Option B" }],
          confirmation: `- ${t} is recorded.`,
        })),
      });
    fs.mkdirSync(path.join(packRepo, "adr-pack"));
    fs.writeFileSync(path.join(packRepo, "adr-pack", "pack.json"), pack(["Package manager", "Monorepo or polyrepo"]));
    git(["add", "-A"], packRepo);
    git(["commit", "--quiet", "-m", "v1"], packRepo);
    git(["tag", "v1"], packRepo);
    fs.writeFileSync(path.join(packRepo, "adr-pack", "pack.json"), pack(["Package manager", "Monorepo or polyrepo", "MFA for privileged roles"]));
    git(["commit", "--quiet", "-am", "v2"], packRepo);
    const bare = path.join(tmp, "pack.git");
    git(["clone", "--quiet", "--bare", packRepo, bare], tmp);

    // Directory source: finds adr-pack/pack.json; --select by number, title and source id.
    const local = localRepo(tmp, "local", {});
    const viaDir = jsn(["import", packRepo, "--select", "1,monorepo-or-polyrepo", "--select", "mfa-for-privileged-roles"], local, env);
    assert.deepEqual(viaDir.imported.map((i: { title: string }) => i.title), ["Package manager", "Monorepo or polyrepo", "MFA for privileged roles"]);
    assert.match(runAdrctl(["import", packRepo, "--select", "nope"], { cwd: local, env, expect: 2 }).stderr, /matches nothing/);

    // Shared ADR repository: git source at a tag, into a proposal worktree.
    const remote = path.join(tmp, "adrs.git");
    git(["init", "--quiet", "--bare", "-b", "main", remote], tmp);
    const adrSrc = path.join(tmp, "adr-src");
    runAdrctl(["init", adrSrc], { cwd: tmp, env });
    git(["add", "-A"], adrSrc);
    git(["commit", "--quiet", "-m", "init"], adrSrc);
    git(["push", "--quiet", remote, "main"], adrSrc);
    const code = localRepo(tmp, "code", {});
    runAdrctl(["connect", remote], { cwd: code, env });
    const packUrl = pathToFileURL(bare).href;
    const viaGit = jsn(["import", packUrl, "--ref", "v1"], code, env);
    assert.equal(viaGit.branch, "adr/import-acme-baseline");
    assert.deepEqual(viaGit.imported.map((i: { id: string }) => i.id), ["ADR-0002", "ADR-0003"], "v1 has two entries");
    assert.ok(viaGit.pack.commit, "records the commit it read");
    const submitted = jsn(["-C", viaGit.worktree, "submit", "--no-pr"], tmp, env);
    assert.equal(submitted.pushed, true);
    assert.deepEqual(jsn(["pending"], code, env).map((p: { id: string }) => p.id), ["ADR-0002", "ADR-0003"]);
    // Importing the whole pack again skips what is already pending on the first branch;
    // the default branch's third entry gets its own branch name and the next number.
    const again = jsn(["import", packUrl], code, env);
    assert.deepEqual(again.skipped.map((s: { existing: string }) => s.existing), [
      "ADR-0002 (pending on adr/import-acme-baseline)",
      "ADR-0003 (pending on adr/import-acme-baseline)",
    ]);
    assert.equal(again.branch, "adr/import-acme-baseline-2");
    assert.deepEqual(again.imported.map((i: { id: string }) => i.id), ["ADR-0004"]);
    assert.equal(jsn(["import", packUrl, "--list"], code, env).entries[0].imported_as, "ADR-0002 (pending on adr/import-acme-baseline)");
    // Writing straight into the cache is refused.
    assert.match(runAdrctl(["import", packRepo, "--no-worktree"], { cwd: code, env, expect: 2 }).stderr, /private cache/);
  });
});

/** The text a fresh `adrctl new` writes (template placeholders only). */
function runAdrctlTemplate(tmp: string): string {
  const repo = localRepo(tmp, `template-${Date.now()}`, {});
  const made = jsn(["new", "Placeholder decision"], repo);
  return fs.readFileSync(made.file, "utf8").replace("number: 1", "number: 3");
}

describe("detect, .adr-dir and the default local directory", () => {
  test("reports existing tooling and formats", () => {
    const tmp = tempDir("adrctl-detect-");
    const nygard = "# 1. Record architecture decisions\n\nDate: 2026-01-01\n\n## Status\n\nAccepted\n\n## Context\n\nx\n";
    const cases: [string, Record<string, string>, string][] = [
      ["none", {}, "none"],
      ["adrtools", { ".adr-dir": "doc/arch", "doc/arch/0001-record-architecture-decisions.md": nygard }, "adr-tools"],
      ["adrs", { "adrs.toml": 'adr_dir = "doc/adr"\nmode = "ng"\n', "doc/adr/0001-x.md": "---\nnumber: 1\nstatus: accepted\n---\n# X\n" }, "adrs"],
      ["log4brains", { ".log4brains.yml": "project:\n  name: x\n  adrFolder: ./docs/adr\n", "docs/adr/20260101-use-x.md": "# Use X\n\n- Status: accepted\n" }, "log4brains"],
      ["madr", { "docs/decisions/0001-use-x.md": adrText("Use X", ACCEPTED) }, "madr"],
      ["adrctl", { ".adr.json": '{"repo": "git@example.com:acme/adrs.git"}' }, "adrctl"],
    ];
    for (const [name, files, tool] of cases) {
      const repo = localRepo(tmp, name, files);
      const d = jsn(["detect"], repo);
      assert.equal(d.tool, tool, name);
      if (name === "adrtools") assert.deepEqual(d.directories[0], { dir: "doc/arch", adrs: 1, naming: "NNNN-title", format: "nygard" });
      if (name === "log4brains") assert.equal(d.directories.find((x: { dir: string }) => x.dir === "docs/adr").naming, "YYYYMMDD-title");
    }
  });

  test(".adr-dir and adrs.toml choose the directory; otherwise docs/decisions", () => {
    const tmp = tempDir("adrctl-dirs-");
    const adrTools = localRepo(tmp, "adr-tools", { ".adr-dir": "doc/arch\n" });
    assert.ok(jsn(["new", "Use X"], adrTools).file.endsWith(path.join("doc", "arch", "0001-use-x.md")));
    const adrs = localRepo(tmp, "adrs", { "adrs.toml": 'adr_dir = "doc/adr"\n[export]\nadr_dir = "nope"\n' });
    assert.ok(jsn(["new", "Use Y"], adrs).file.endsWith(path.join("doc", "adr", "0001-use-y.md")));
    const plain = localRepo(tmp, "plain", {});
    assert.ok(jsn(["new", "Use Z"], plain).file.endsWith(path.join("docs", "decisions", "0001-use-z.md")));
  });
});

describe("compatibility details", () => {
  test("front matter readable line by line, with a number adrs needs", () => {
    const tmp = tempDir("adrctl-compat-");
    const repo = localRepo(tmp, "repo", {});
    const made = jsn(["new", "Use X"], repo);
    const text = fs.readFileSync(made.file, "utf8");
    const fm = text.split("---")[1]!;
    assert.ok(!fm.includes("#"), "no inline comments (Structurizr reads status/date line by line)");
    assert.match(fm, /^status: proposed$/m);
    assert.match(fm, /^date: \d{4}-\d{2}-\d{2}$/m);
    assert.match(fm, /^number: 1$/m);
    // number tracks renumbering, and a mismatch is an error.
    runAdrctl(["renumber", "1", "5"], { cwd: repo });
    const moved = path.join(repo, "docs", "decisions", "0005-use-x.md");
    assert.equal(frontMatter(moved)["number"], "5");
    fs.writeFileSync(moved, fs.readFileSync(moved, "utf8").replace("number: 5", "number: 6"));
    const v = jsn(["validate"], repo, BASE_ENV, 1);
    assert.match(v.issues[0].message, /number 6 does not match the file name \(ADR-0005\)/);
  });
});

describe("agents: the decisions block in AGENTS.md / CLAUDE.md", () => {
  test("helpers", () => {
    assert.equal(webUrl("git@github.com:acme/adrs.git", "main", "decisions/0001-x.md"), "https://github.com/acme/adrs/blob/main/decisions/0001-x.md");
    assert.equal(webUrl("https://gitlab.com/acme/adrs", "trunk", "d/0001-x.md"), "https://gitlab.com/acme/adrs/-/blob/trunk/d/0001-x.md");
    assert.equal(webUrl("/srv/git/adrs.git", "main", "x"), null);
    const tmp = tempDir("adrctl-static-");
    fs.mkdirSync(path.join(tmp, "src", "db"), { recursive: true });
    assert.equal(staticDir("src/db/**", tmp), "src/db");
    assert.equal(staticDir("./src/*/x.ts", tmp), "src");
    assert.equal(staticDir("*.sql", tmp), "");
    assert.equal(staticDir("src/db", tmp), "src/db");
    assert.equal(staticDir("src/db/schema.sql", tmp), "src/db");
  });

  test("generates, checks and nests the block", () => {
    const tmp = tempDir("adrctl-agents-");
    const scoped = adrText("Use PostgreSQL", `${ACCEPTED}\npaths: ["src/db/**"]`);
    const repo = localRepo(tmp, "repo", {
      "CLAUDE.md": "# Project notes\n\nRun `npm test` before pushing.\n",
      "docs/decisions/0001-org-wide.md": adrText("Log in JSON", ACCEPTED),
      "docs/decisions/0002-use-postgresql.md": scoped,
      "docs/decisions/0003-not-yet.md": adrText("Undecided", "status: proposed\ndate: 2026-01-01"),
      "src/db/schema.sql": "x\n",
    });
    const noInstructions = localRepo(tmp, "no-instructions", { "docs/decisions/0001-x.md": adrText("X", ACCEPTED) });
    assert.match(runAdrctl(["agents"], { cwd: noInstructions, expect: 2 }).stderr, /pass --file AGENTS\.md/);

    const first = jsn(["agents"], repo);
    assert.deepEqual(first.decisions, ["ADR-0002", "ADR-0001"], "scoped before organisation-wide; proposals excluded");
    let claude = fs.readFileSync(path.join(repo, "CLAUDE.md"), "utf8");
    assert.ok(claude.startsWith("# Project notes\n\nRun `npm test` before pushing.\n\n<!-- adrctl:decisions:start -->"), "hand-written text kept");
    assert.ok(claude.includes("- **[ADR-0002](docs/decisions/0002-use-postgresql.md)** Use PostgreSQL: All code under src/db uses the repository layer. *(applies to `src/db/**`)*"));
    assert.equal(jsn(["agents", "--check"], repo).files[0].changed, false, "idempotent");

    // A new accepted ADR makes the block stale.
    fs.writeFileSync(path.join(repo, "docs", "decisions", "0004-use-otel.md"), adrText("Use OpenTelemetry", ACCEPTED));
    assert.equal(jsn(["agents", "--check"], repo, BASE_ENV, 1).files[0].changed, true);

    // --nested moves path-scoped decisions next to the code they govern.
    const nested = jsn(["agents", "--nested", "--file", "CLAUDE.md", "--file", "AGENTS.md"], repo);
    const files = nested.files.map((f: { file: string }) => path.relative(repo, f.file).split(path.sep).join("/"));
    assert.deepEqual(files, ["CLAUDE.md", "AGENTS.md", "src/db/CLAUDE.md", "src/db/AGENTS.md"]);
    claude = fs.readFileSync(path.join(repo, "CLAUDE.md"), "utf8");
    assert.ok(!claude.includes("ADR-0002"), "the scoped decision moved out of the root file");
    const dbFile = fs.readFileSync(path.join(repo, "src", "db", "CLAUDE.md"), "utf8");
    assert.ok(dbFile.includes("[ADR-0002](../../docs/decisions/0002-use-postgresql.md)"), "links are relative to the nested file");
    assert.equal(jsn(["agents", "--nested", "--check", "--file", "CLAUDE.md", "--file", "AGENTS.md"], repo).files.every((f: { changed: boolean }) => !f.changed), true);

    // When the decision stops being scoped there, its nested block says so instead of going stale.
    fs.writeFileSync(path.join(repo, "docs", "decisions", "0002-use-postgresql.md"), scoped.replace("status: accepted", "status: deprecated"));
    jsn(["agents", "--nested", "--file", "CLAUDE.md", "--file", "AGENTS.md"], repo);
    assert.match(fs.readFileSync(path.join(repo, "src", "db", "CLAUDE.md"), "utf8"), /No accepted ADRs are scoped to this directory/);

    // A damaged block is never guessed at.
    fs.writeFileSync(path.join(repo, "AGENTS.md"), "<!-- adrctl:decisions:start -->\nhand text\n");
    assert.match(runAdrctl(["agents"], { cwd: repo, expect: 2 }).stderr, /restore exactly one pair/);
    assert.equal(fs.readFileSync(path.join(repo, "AGENTS.md"), "utf8"), "<!-- adrctl:decisions:start -->\nhand text\n");
  });
});

describe("real adrs", { skip: !process.env["ADRS_BIN"] && "set ADRS_BIN to an adrs binary to run" }, () => {
  test("adrs imports our export and reads the ADRs adrctl writes", async () => {
    const { spawnSync } = await import("node:child_process");
    const adrs = (args: string[], cwd: string) => {
      const r = spawnSync(process.env["ADRS_BIN"]!, args, { cwd, encoding: "utf8", env: { ...BASE_ENV, EDITOR: "true", VISUAL: "true" }, input: "" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const tmp = tempDir("adrctl-adrs-");
    const src = localRepo(tmp, "src", { "docs/decisions/0001-publish-domain-events-through-a-transactional-outbox.md": OUTBOX });
    const packFile = path.join(tmp, "pack.json");
    // adrs 0.12 rejects schema-valid consequences (a list or an object); --adrs-compat writes its string form.
    runAdrctl(["export", "--output", packFile, "--adrs-compat"], { cwd: src });
    const target = localRepo(tmp, "adrs-repo", {});
    adrs(["init"], target);
    adrs(["import", "json", packFile, "--renumber"], target);
    assert.ok(exists(path.join(target, "doc", "adr", "0002-publish-domain-events-through-a-transactional-outbox.md")));
    // And adrs reads files written by adrctl import (it needs the `number` front matter).
    const dst = localRepo(tmp, "dst", {});
    runAdrctl(["import", packFile], { cwd: dst });
    const exported = JSON.parse(adrs(["export", "json", "--dir", "docs/decisions"], dst));
    assert.deepEqual(exported.adrs.map((a: { number: number; title: string }) => [a.number, a.title]), [[1, "Publish domain events through a transactional outbox"]]);
  });
});
