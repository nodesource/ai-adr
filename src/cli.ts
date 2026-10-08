// Command-line definition, parsing, help and dispatch.

import { DEFAULT_BRANCH, DEFAULT_DIR, STATUSES, VERSION } from "./adr.ts";
import type { Args } from "./args.ts";
import { cmdCheckout, cmdNew, cmdRenumber, cmdStatus, cmdSubmit, cmdWorktree } from "./commands/authoring.ts";
import { cmdAgents } from "./commands/agents.ts";
import { cmdDetect, cmdExport, cmdImport } from "./commands/interop.ts";
import { cmdList, cmdPending, cmdRelevant, cmdSearch, cmdShow, cmdSync, cmdWhere } from "./commands/query.ts";
import { cmdCleanup, cmdConnect, cmdIndex, cmdInit, cmdValidate } from "./commands/repo.ts";
import { AdrError } from "./util.ts";

type Key = Exclude<keyof Args, "command">;

interface OptionSpec {
  /** Long name without dashes, e.g. "include-proposed". */
  flag: string;
  key: Key;
  kind: "boolean" | "string" | "int" | "list";
  short?: string;
  help: string;
  metavar?: string;
  choices?: readonly string[];
  /** Value used when the option is given without one (e.g. `--diff` means `--diff auto`). */
  implicit?: string;
}

interface PositionalSpec {
  key: Key;
  name: string;
  /** one: exactly one; optional: zero or one; many: zero or more; some: one or more. */
  arity: "one" | "optional" | "many" | "some";
  help?: string;
}

interface CommandSpec {
  name: string;
  help: string;
  run: (args: Args) => number;
  options?: OptionSpec[];
  positionals?: PositionalSpec[];
}

const COMMON: OptionSpec[] = [
  { flag: "chdir", short: "C", key: "chdir", kind: "string", metavar: "DIR", help: "run as if started in DIR" },
  { flag: "repo", key: "repo", kind: "string", metavar: "URL", help: "git URL (or local path) of the shared ADR repository" },
  { flag: "path", key: "path", kind: "string", metavar: "DIR", help: "use this existing local checkout of the ADR repository" },
  { flag: "dir", key: "dir", kind: "string", metavar: "DIR", help: `ADR directory inside the ADR repository (default ${DEFAULT_DIR})` },
  { flag: "branch", key: "branch", kind: "string", metavar: "NAME", help: `main branch of the ADR repository (default ${DEFAULT_BRANCH})` },
  { flag: "project", key: "project", kind: "string", metavar: "NAME", help: "name of this code repository for `repos` matching" },
  { flag: "offline", key: "offline", kind: "boolean", help: "never touch the network" },
  { flag: "refresh", key: "refresh", kind: "boolean", help: "fetch the ADR repo even if recently fetched" },
  { flag: "json", key: "json", kind: "boolean", help: "machine-readable output" },
];

const COMMANDS: CommandSpec[] = [
  {
    name: "where",
    help: "show the resolved configuration and ADR location",
    run: cmdWhere,
    options: [{ flag: "check", key: "check", kind: "boolean", help: "also sync and check the ADR repo is reachable" }],
  },
  { name: "sync", help: "clone or refresh the cached copy of the shared ADR repository", run: cmdSync },
  {
    name: "list",
    help: "list ADRs",
    run: cmdList,
    options: [
      { flag: "status", key: "status", kind: "list", metavar: "STATUS", help: "filter by status (repeatable or comma-separated)" },
      { flag: "tag", key: "tag", kind: "list", metavar: "TAG", help: "filter by tag (repeatable or comma-separated)" },
    ],
  },
  {
    name: "show",
    help: "print one or more ADRs",
    run: cmdShow,
    positionals: [{ key: "ids", name: "ID", arity: "some", help: "ADR ids, e.g. ADR-0012 or 12" }],
  },
  {
    name: "search",
    help: "keyword search over titles, tags and bodies",
    run: cmdSearch,
    positionals: [{ key: "query", name: "WORD", arity: "some" }],
    options: [
      { flag: "status", key: "status", kind: "list", metavar: "STATUS", help: "filter by status" },
      { flag: "limit", key: "limit", kind: "int", metavar: "N", help: "maximum results (default 10)" },
    ],
  },
  {
    name: "relevant",
    help: "find accepted ADRs that govern this repository or a set of files",
    run: cmdRelevant,
    positionals: [{ key: "files", name: "FILE", arity: "many", help: "files (relative to the code repo root)" }],
    options: [
      {
        flag: "diff",
        key: "diff",
        kind: "string",
        metavar: "BASE",
        implicit: "auto",
        help: "add files changed since BASE (default: origin/HEAD), plus uncommitted and untracked files",
      },
      { flag: "include-proposed", key: "includeProposed", kind: "boolean", help: "also include proposed ADRs on the main branch" },
      { flag: "no-global", key: "noGlobal", kind: "boolean", help: "omit organisation-wide ADRs (repos: ['*'], no paths)" },
      { flag: "format", key: "format", kind: "string", metavar: "FORMAT", choices: ["text", "markdown", "json"], help: "text (default), markdown or json" },
    ],
  },
  {
    name: "new",
    help: "start a new ADR (in its own worktree + branch when the ADR repo is shared)",
    run: cmdNew,
    positionals: [{ key: "title", name: "TITLE", arity: "some" }],
    options: [
      { flag: "tags", key: "tags", kind: "list", metavar: "TAGS", help: "comma-separated tags" },
      { flag: "repos", key: "repos", kind: "list", metavar: "GLOBS", help: "repo-name globs this decision governs (default: *)" },
      { flag: "paths", key: "paths", kind: "list", metavar: "GLOBS", help: "path globs this decision governs (default: whole repo)" },
      { flag: "supersedes", key: "supersedes", kind: "list", metavar: "IDS", help: "ADR ids this decision replaces" },
      { flag: "related", key: "related", kind: "list", metavar: "IDS", help: "related ADR ids" },
      { flag: "decision-makers", key: "decisionMakers", kind: "list", metavar: "NAMES", help: "comma-separated decision makers" },
      { flag: "number", key: "number", kind: "int", metavar: "N", help: "force a specific number (normally allocated automatically)" },
      { flag: "no-worktree", key: "noWorktree", kind: "boolean", help: "write into the store directly, no branch" },
    ],
  },
  {
    name: "submit",
    help: "validate, commit, push and open a pull request for an ADR worktree",
    run: cmdSubmit,
    options: [
      { flag: "message", short: "m", key: "message", kind: "string", metavar: "MSG", help: "commit message" },
      { flag: "draft", key: "draft", kind: "boolean", help: "open the pull request as a draft" },
      { flag: "reviewer", key: "reviewer", kind: "list", metavar: "WHO", help: "request review from these GitHub users/teams" },
      { flag: "no-pr", key: "noPr", kind: "boolean", help: "push but do not open a pull request" },
      { flag: "no-push", key: "noPush", kind: "boolean", help: "commit only" },
    ],
  },
  {
    name: "status",
    help: "change an ADR's status (accept, reject, deprecate, supersede)",
    run: cmdStatus,
    positionals: [
      { key: "id", name: "ID", arity: "one" },
      { key: "newStatus", name: "STATUS", arity: "one", help: STATUSES.join("|") },
    ],
    options: [
      { flag: "superseded-by", key: "supersededBy", kind: "string", metavar: "ID", help: "required when the new status is superseded" },
      { flag: "decision-makers", key: "decisionMakers", kind: "list", metavar: "NAMES", help: "add decision makers (e.g. the approvers)" },
    ],
  },
  {
    name: "worktree",
    help: "open a worktree + branch from the latest main for other edits (scope, links, typos)",
    run: cmdWorktree,
    positionals: [{ key: "name", name: "NAME", arity: "some", help: "short description, used in the branch name" }],
  },
  {
    name: "checkout",
    help: "open a worktree for an existing proposal branch (e.g. one pushed from another machine)",
    run: cmdCheckout,
    positionals: [{ key: "ref", name: "ID_OR_BRANCH", arity: "one", help: "ADR id (e.g. ADR-0042) or branch (adr/0042-...)" }],
  },
  {
    name: "validate",
    help: "check ADR files for format and consistency problems",
    run: cmdValidate,
    positionals: [{ key: "files", name: "FILE", arity: "many", help: "limit per-file checks to these ADR files" }],
    options: [
      { flag: "strict", key: "strict", kind: "boolean", help: "treat quality warnings as errors (use in CI)" },
      {
        flag: "require-decided",
        key: "requireDecided",
        kind: "boolean",
        help: "error on ADRs still 'proposed' (the PR merge gate; pass the PR's changed files)",
      },
    ],
  },
  {
    name: "index",
    help: "regenerate the ADR index table in <dir>/README.md",
    run: cmdIndex,
    options: [
      { flag: "check", key: "check", kind: "boolean", help: "exit 1 if the index is out of date" },
      { flag: "output", key: "output", kind: "string", metavar: "FILE", help: "index file (default <dir>/README.md)" },
    ],
  },
  {
    name: "renumber",
    help: "renumber an ADR and update references (fixes number collisions)",
    run: cmdRenumber,
    positionals: [
      { key: "old", name: "OLD", arity: "one" },
      { key: "newNumber", name: "NEW", arity: "optional", help: "new number (default: next free)" },
    ],
  },
  { name: "pending", help: "list in-flight ADR proposals (unmerged adr/* branches)", run: cmdPending },
  {
    name: "import",
    help: "adopt ADRs from a decision pack (JSON-ADR) as proposals, or check imported ones against it",
    run: cmdImport,
    positionals: [
      { key: "source", name: "SOURCE", arity: "one", help: "JSON-ADR file, directory or repository containing one, or git URL" },
    ],
    options: [
      { flag: "select", key: "select", kind: "list", metavar: "ENTRIES", help: "entries to import: number, title, or source id (comma-separated)" },
      { flag: "list", key: "list", kind: "boolean", help: "show the pack's entries and which are already imported" },
      { flag: "check", key: "check", kind: "boolean", help: "report imported ADRs the pack has changed or dropped (exit 1)" },
      { flag: "dry-run", key: "dryRun", kind: "boolean", help: "print the ADRs that would be created, write nothing" },
      { flag: "pack-path", key: "packPath", kind: "string", metavar: "PATH", help: "pack file inside the directory or repository (default pack.json or adr-pack/pack.json)" },
      { flag: "ref", key: "ref", kind: "string", metavar: "REF", help: "branch, tag or commit of a git source (default: its default branch)" },
      { flag: "no-worktree", key: "noWorktree", kind: "boolean", help: "write into the store directly, no branch (not for the shared cache)" },
    ],
  },
  {
    name: "export",
    help: "write ADRs as JSON-ADR v1 (the adrs interchange format; also the decision-pack format)",
    run: cmdExport,
    positionals: [{ key: "ids", name: "ID", arity: "many", help: "ADRs to export (default: all)" }],
    options: [
      { flag: "status", key: "status", kind: "list", metavar: "STATUS", help: "only ADRs with these statuses" },
      { flag: "output", key: "output", kind: "string", metavar: "FILE", help: "write to FILE instead of standard output" },
      { flag: "base-url", key: "baseUrl", kind: "string", metavar: "URL", help: "set each source_uri to URL/<file name>" },
      { flag: "name", key: "repoName", kind: "string", metavar: "NAME", help: "repository (pack) name to record" },
      { flag: "format", key: "format", kind: "string", metavar: "FORMAT", choices: ["json-adr"], help: "json-adr (the only format)" },
      {
        flag: "adrs-compat",
        key: "adrsCompat",
        kind: "boolean",
        help: "write consequences as one string, the only form `adrs import json` (0.12) accepts; not schema-valid",
      },
    ],
  },
  {
    name: "detect",
    help: "report the ADR tooling and conventions a repository already uses",
    run: cmdDetect,
  },
  {
    name: "agents",
    help: "keep the governing ADRs in AGENTS.md / CLAUDE.md as a generated block",
    run: cmdAgents,
    options: [
      { flag: "file", key: "file", kind: "list", metavar: "FILE", help: "instruction file(s) to update (default: existing AGENTS.md and CLAUDE.md)" },
      { flag: "check", key: "check", kind: "boolean", help: "exit 1 if a block is out of date, write nothing" },
      { flag: "nested", key: "nested", kind: "boolean", help: "put path-scoped ADRs in instruction files in the directories they govern" },
      { flag: "max", key: "max", kind: "int", metavar: "N", help: `most decisions listed per file (default 30)` },
      { flag: "no-global", key: "noGlobal", kind: "boolean", help: "omit organisation-wide ADRs" },
    ],
  },
  {
    name: "cleanup",
    help: "remove worktrees for merged proposals",
    run: cmdCleanup,
    options: [{ flag: "dry-run", key: "dryRun", kind: "boolean", help: "show what would be removed" }],
  },
  {
    name: "connect",
    help: "point this code repository at a shared ADR repository (writes .adr.json)",
    run: cmdConnect,
    positionals: [{ key: "repoUrl", name: "REPO_URL", arity: "one" }],
    options: [{ flag: "force", key: "force", kind: "boolean", help: "overwrite an existing .adr.json" }],
  },
  {
    name: "init",
    help: "scaffold a new shared ADR repository",
    run: cmdInit,
    positionals: [{ key: "target", name: "DIR", arity: "optional", help: "directory to create (default: current directory)" }],
    options: [{ flag: "force", key: "force", kind: "boolean", help: "overwrite existing files" }],
  },
];

class UsageError extends Error {
  command: CommandSpec | null;
  constructor(message: string, command: CommandSpec | null) {
    super(message);
    this.command = command;
  }
}

// ---------------------------------------------------------------------------
// help
// ---------------------------------------------------------------------------

function optionLabel(o: OptionSpec): string {
  const names = (o.short ? `-${o.short}, ` : "") + `--${o.flag}`;
  if (o.kind === "boolean") return names;
  const mv = o.metavar ?? "VALUE";
  return o.implicit ? `${names} [${mv}]` : `${names} ${mv}`;
}

function table(rows: [string, string][]): string {
  const width = Math.min(30, Math.max(...rows.map(([a]) => a.length)) + 2);
  return rows.map(([a, b]) => (a.length + 2 > width ? `  ${a}\n  ${" ".repeat(width)}${b}` : `  ${a.padEnd(width)}${b}`)).join("\n");
}

function positionalUsage(p: PositionalSpec): string {
  switch (p.arity) {
    case "one":
      return p.name;
    case "optional":
      return `[${p.name}]`;
    case "many":
      return `[${p.name} ...]`;
    case "some":
      return `${p.name} [${p.name} ...]`;
  }
}

function usage(cmd: CommandSpec | null): string {
  if (!cmd) return "usage: adrctl [options] <command> [command options]";
  return ["usage: adrctl", cmd.name, "[options]", ...(cmd.positionals ?? []).map(positionalUsage)].join(" ");
}

function help(cmd: CommandSpec | null): string {
  const parts = [usage(cmd), ""];
  if (cmd) {
    parts.push(cmd.help);
    const pos = (cmd.positionals ?? []).filter((p) => p.help);
    if (pos.length) parts.push("", "arguments:", table(pos.map((p) => [p.name, p.help!])));
    if (cmd.options?.length) parts.push("", "options:", table(cmd.options.map((o) => [optionLabel(o), o.help])));
  } else {
    parts.push(
      "Manage a team's shared Architecture Decision Records (MADR) in git.",
      "",
      "commands:",
      table(COMMANDS.map((c) => [c.name, c.help])),
    );
  }
  parts.push(
    "",
    "common options (before or after the command):",
    table([...COMMON.map((o): [string, string] => [optionLabel(o), o.help]), ["-h, --help", "show help"], ["--version", "show the version"]]),
  );
  if (!cmd) {
    parts.push(
      "",
      "Configuration: .adr.json in the code repo, ADRCTL_* environment variables, or the",
      "user config file (see `adrctl where`). Run `adrctl <command> --help` for details.",
    );
  }
  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// parsing
// ---------------------------------------------------------------------------

function findOption(specs: OptionSpec[], token: string): OptionSpec | undefined {
  if (token.startsWith("--")) return specs.find((o) => o.flag === token.slice(2));
  return specs.find((o) => o.short === token.slice(1));
}

/** Locate the command token: the first argument that is not a common option or its value. */
function findCommand(argv: string[]): number {
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!;
    if (tok === "--") return i + 1 < argv.length ? i + 1 : -1;
    if (!tok.startsWith("-") || tok === "-") return i;
    const [name] = tok.split("=", 1);
    const spec = findOption(COMMON, name!);
    if (spec && spec.kind !== "boolean" && !tok.includes("=") && !(spec.short && tok.length > 2 && !tok.startsWith("--"))) i++;
  }
  return -1;
}

export type ParseResult = { kind: "run"; args: Args; command: CommandSpec } | { kind: "exit"; code: number };

export function parse(argv: string[]): ParseResult {
  if (argv.includes("--version")) {
    process.stdout.write(`adrctl ${VERSION}\n`);
    return { kind: "exit", code: 0 };
  }
  const ci = findCommand(argv);
  const command = ci >= 0 ? COMMANDS.find((c) => c.name === argv[ci]) ?? null : null;
  const wantsHelp = argv.some((a, i) => (a === "-h" || a === "--help") && (ci < 0 || i !== ci));
  if (wantsHelp) {
    process.stdout.write(help(command) + "\n");
    return { kind: "exit", code: 0 };
  }
  if (ci < 0) throw new UsageError("a command is required", null);
  if (!command) throw new UsageError(`unknown command '${argv[ci]}' (choose from ${COMMANDS.map((c) => c.name).join(", ")})`, null);

  const specs = [...COMMON, ...(command.options ?? [])];
  const args: Args = { command: command.name, offline: false, refresh: false, json: false };
  const bag = args as unknown as Record<string, unknown>;
  const positionals: string[] = [];
  const rest = argv.filter((_, i) => i !== ci);
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i]!;
    if (tok === "--") {
      positionals.push(...rest.slice(i + 1));
      break;
    }
    if (!tok.startsWith("-") || tok === "-" || /^-\d/.test(tok)) {
      positionals.push(tok);
      continue;
    }
    let name = tok;
    let inline: string | undefined;
    if (tok.startsWith("--") && tok.includes("=")) {
      name = tok.slice(0, tok.indexOf("="));
      inline = tok.slice(tok.indexOf("=") + 1);
    } else if (!tok.startsWith("--") && tok.length > 2) {
      name = tok.slice(0, 2); // -Cdir / -mmessage
      inline = tok.slice(2);
    }
    const spec = findOption(specs, name);
    if (!spec) throw new UsageError(`unrecognized option '${name}'`, command);
    if (spec.kind === "boolean") {
      if (inline !== undefined) throw new UsageError(`option '--${spec.flag}' does not take a value`, command);
      bag[spec.key] = true;
      continue;
    }
    let value = inline;
    if (value === undefined) {
      const next = rest[i + 1];
      if (next !== undefined && (!next.startsWith("-") || next === "-")) {
        value = next;
        i++;
      } else if (spec.implicit !== undefined) {
        value = spec.implicit;
      } else {
        throw new UsageError(`option '${optionLabel(spec)}' expects a value`, command);
      }
    }
    if (spec.choices && !spec.choices.includes(value)) {
      throw new UsageError(`invalid value '${value}' for --${spec.flag} (choose from ${spec.choices.join(", ")})`, command);
    }
    if (spec.kind === "int") {
      if (!/^-?\d+$/.test(value)) throw new UsageError(`--${spec.flag} expects an integer, got '${value}'`, command);
      bag[spec.key] = Number.parseInt(value, 10);
    } else if (spec.kind === "list") {
      const list = (bag[spec.key] as string[] | undefined) ?? [];
      list.push(value);
      bag[spec.key] = list;
    } else {
      bag[spec.key] = value;
    }
  }

  // Required positionals are filled left to right; optional and variadic ones share
  // whatever is left over. So `status 12` reports the missing STATUS, not ID.
  const pos = command.positionals ?? [];
  const required = pos.filter((s) => s.arity === "one" || s.arity === "some").length;
  let surplus = positionals.length - required;
  let k = 0;
  for (const spec of pos) {
    if (spec.arity === "one" || spec.arity === "some") {
      if (k >= positionals.length) throw new UsageError(`missing argument ${spec.name}`, command);
      if (spec.arity === "one") {
        bag[spec.key] = positionals[k++];
      } else {
        const take = 1 + Math.max(0, surplus);
        surplus = Math.min(surplus, 0);
        bag[spec.key] = positionals.slice(k, k + take);
        k += take;
      }
    } else if (spec.arity === "optional") {
      if (surplus > 0) {
        bag[spec.key] = positionals[k++];
        surplus--;
      }
    } else {
      const take = Math.max(0, surplus);
      surplus -= take;
      bag[spec.key] = positionals.slice(k, k + take);
      k += take;
    }
  }
  if (k < positionals.length) throw new UsageError(`unrecognized arguments: ${positionals.slice(k).join(" ")}`, command);
  return { kind: "run", args, command };
}

export function main(argv: string[]): number {
  try {
    const parsed = parse(argv);
    if (parsed.kind === "exit") return parsed.code;
    return parsed.command.run(parsed.args);
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`${usage(err.command)}\nadrctl: error: ${err.message}\n`);
      return 2;
    }
    if (err instanceof AdrError) {
      process.stderr.write(`adrctl: error: ${err.message}\n`);
      return 2;
    }
    // Exit 1 is reserved for "validation/check failed"; anything unexpected is an error (2).
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
    process.stderr.write(`adrctl: unexpected error: ${detail}\n`);
    return 2;
  }
}
