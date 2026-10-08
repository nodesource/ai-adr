# ADR conventions

Reference for the `adr` skills. Read the section you need. You do not need the whole file.

## Contents

- Running adrctl
- File format
- Front matter fields
- Scoping: repos, paths, tags
- Writing good Confirmation rules
- Statuses and lifecycle
- Team workflow and collaboration
- Decision packs (import and export)
- Agent instruction files (AGENTS.md / CLAUDE.md)
- Working with other ADR tools
- Configuration

## Running adrctl

All skills use one dependency-free Node.js CLI (Node 20+), bundled into a single file:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" <command> [options]
```

Outside Claude Code, the script is at `scripts/adrctl.mjs` in the plugin directory, the
ADR repository ships a copy at `tools/adrctl.mjs`, and `npx github:<org>/ai-adr` runs it
straight from the ai-adr repository.

Global options go before or after the command: `-C DIR` (run as if in DIR), `--json`,
`--offline`, `--refresh`. Exit codes: 0 ok, 1 validation or check failed, 2 error.

| Command | Purpose |
| --- | --- |
| `where [--check]` | Show which ADR repo is in use, the cache path, and reachability |
| `sync` | Clone or refresh the cached copy of the shared ADR repo |
| `list [--status S] [--tag T]` | List ADRs |
| `show ID...` | Print ADRs in full |
| `search WORDS... [--status S]` | Keyword search over title, tags and body |
| `relevant [FILES...] [--diff [BASE]] [--format markdown]` | Accepted ADRs that govern this repo or these files |
| `pending` | In-flight proposals (unmerged `adr/*` branches) |
| `new TITLE [--tags] [--repos] [--paths] [--supersedes] [--related]` | Start a proposal in its own worktree and branch |
| `submit [-C WORKTREE] [--draft] [--reviewer R] [--no-pr]` | Validate, commit, push, open a PR |
| `status ID STATUS [--superseded-by ID] [--decision-makers X]` | Change status (rejecting a superseding proposal restores what it would have replaced) |
| `checkout ID_OR_BRANCH` | Worktree for an existing proposal branch, e.g. one pushed from another machine |
| `worktree NAME` | Worktree + branch from latest `main` for other edits (scope, links, typos) |
| `validate [--strict] [--require-decided] [FILE...]` | Check format and cross-references (`--require-decided`: the PR merge gate) |
| `index [--check]` | Regenerate `<dir>/README.md` |
| `renumber FILE_OR_ID [NEW]` | Fix a number collision (name the file when two share a number) |
| `cleanup [--dry-run]` | Remove worktrees of merged proposals (never unpushed or uncommitted work) |
| `connect GIT_URL` | Write `.adr.json` in a code repo |
| `init [DIR]` | Scaffold a new shared ADR repo |
| `import SOURCE [--select E] [--list] [--check] [--dry-run]` | Adopt entries of a decision pack as proposals; `--check` reports pack drift |
| `export [ID...] [--output F] [--status S] [--base-url URL] [--adrs-compat]` | Write ADRs as JSON-ADR v1 (also the pack format) |
| `detect` | Report the ADR tooling and conventions a repository already uses |
| `agents [--file F] [--check] [--nested]` | Keep the governing ADRs in AGENTS.md / CLAUDE.md as a generated block |

## File format

One decision per file: `<dir>/NNNN-lowercase-title.md` (for example
`decisions/0042-use-kafka-for-domain-events.md`). The ADR id is `ADR-0042`. Numbers are
allocated by `adrctl new` and never reused.

`<dir>` is `decisions/` in a shared ADR repository. In a code repository that keeps its
own ADRs it is, in order: `dir` in `.adr.json`, the directory named by adr-tools'
`.adr-dir` or adrs' `adrs.toml`, an existing `docs/decisions`, `docs/adr`, `doc/adr`,
`decisions` or `adr`, else MADR's own convention, `docs/decisions`.

The body follows [MADR 4](https://adr.github.io/madr/):

```markdown
# <Short title stating the problem and the solution>

## Context and Problem Statement
## Decision Drivers            (optional but recommended)
## Considered Options
## Decision Outcome
Chosen option: "<option>", because <justification>.
### Consequences
### Confirmation              (required for accepted ADRs)
## Pros and Cons of the Options
## More Information            (optional)
```

`Context and Problem Statement` and `Decision Outcome` are required. Delete template
guidance comments (`<!-- ... -->`) before a decision is accepted.

## Front matter fields

```yaml
---
number: 42                    # must match the file name; adrs skips files without it
status: proposed              # proposed | accepted | rejected | deprecated | superseded
date: 2026-10-07              # date of the last status change
decision-makers: [alice, platform-team]
consulted: [security-team]
informed: [all-engineering]
tags: [messaging, events]
repos: ["*"]                  # globs on code repository names; "*" = every repo
paths: ["src/events/**", "*.avsc"]   # globs inside those repos; [] = whole repo
supersedes: [ADR-0007]
superseded-by:                # ADR id, set only when status is superseded
related: [ADR-0012]
review-by: 2027-10-01         # optional: revisit date; validate warns once it passes
source: https://...           # set by `adrctl import`: the pack entry this came from
source-pack: acme/baseline    # set by `adrctl import`: the pack's name
source-hash: 3f2a9c1b7e44     # set by `adrctl import`: fingerprint for `import --check`
---
```

Only flat keys, scalars and lists are supported (inline `[a, b]` or `- item` lines).
Quote globs that start with `*`. The comments above are documentation only: keep real
front matter free of inline comments, because Structurizr's MADR importer reads
`status:` and `date:` line by line and would take a comment as part of the value.

## Scoping: repos, paths, tags

Scoping is how agents find the ADRs that govern a change, so set it deliberately.

- `repos`: glob patterns matched against the code repository name (from `.adr.json`
  `project`, otherwise the `origin` remote's name). `["*"]` means organisation-wide.
  Examples: `["payments-*", "checkout"]`.
- `paths`: gitignore-style globs within those repos. `**` spans directories, a pattern
  without `/` matches a file name anywhere (`*.sql`), a directory matches its contents
  (`src/db`). Leave empty when the decision applies to the whole repository.
- `tags`: short lowercase topics used by `search` (for example `database`,
  `observability`, `auth`). Reuse existing tags: check `adrctl list --json`.

`adrctl relevant` sorts results into tiers:

| Tier | Meaning |
| --- | --- |
| `path` | The ADR's `paths` match files in the change. Highest relevance. |
| `scoped` | No files were given, and the ADR governs specific paths in this repo. |
| `repo` | The ADR names this repository explicitly and has no `paths`. |
| `global` | Organisation-wide ADR (`repos: ["*"]`, no `paths`). |

Scope `paths` to the code that the Confirmation rules constrain, not only to where the
subject lives. A rule like "HTTP handlers never build SQL strings" governs `src/api/**`
as much as `src/db/**`. If you cannot enumerate the paths, leave `paths` empty so the
ADR applies to the whole repository.

Scoping finds the obvious matches. Always complement it with `search` on the concepts
involved, because a decision about "messaging" may matter to a file no glob mentions.

## Writing good Confirmation rules

`### Confirmation` is what reviewers check a diff against. Each bullet should be a
rule a reviewer can verify by reading code, configuration or CI output:

- Good: "Services publish domain events only through `lib/events.publish()`; no direct
  imports of `confluent_kafka` outside `lib/events/`."
- Good: "Every new HTTP endpoint has an OpenAPI entry in `api/openapi.yaml`."
- Good: "Terraform for data stores lives in `infra/data/` and enables encryption at rest."
- Too vague: "Use events appropriately." / "Follow best practices."

Where a rule can be automated (a lint rule, an import-linter contract, an ArchUnit
test, a CI check), name it. Then review can say whether it ran.

## Statuses and lifecycle

```
proposed --> accepted --> deprecated
    |            \--> superseded (by a newer accepted ADR)
    \--> rejected
```

- `proposed`: being discussed in a PR. Not binding. Agents may mention it but must not
  enforce it.
- `accepted`: binding. Changes must follow it or propose a superseding ADR.
- `rejected`: declined. Kept so the same idea is not proposed again without new
  arguments.
- `deprecated`: no longer applies, with no replacement.
- `superseded`: replaced. `superseded-by` names the replacement, which must be
  `accepted` and must list this ADR in `supersedes`. `adrctl validate` enforces both
  sides.

Accepted ADRs are immutable in substance. Allowed edits: status changes, `date`,
`superseded-by`, links in `related` or More Information, retrieval metadata (`tags`,
and `repos`/`paths` corrections that match the decision's original intent), and typo
fixes. Changing the decision itself, including its Confirmation rules, means a new ADR
that supersedes it.

## Team workflow and collaboration

1. **Consult**: `relevant` and `search` before designing. Check `pending` to see if
   someone is already proposing the same thing, and join that PR instead of
   duplicating it.
2. **Propose**: `new` creates `adr/NNNN-slug` in its own git worktree under the adrctl
   cache, based on the latest `main`. The user's checkouts are never touched.
3. **Submit**: `submit` validates, commits, pushes and opens a PR with `gh`. If
   another proposal claimed the same number first, `submit` renumbers before pushing.
4. **Discuss**: reviewers comment on the PR. The author's agent updates the file in
   the same worktree and runs `submit` again to push.
5. **Decide**: a decision maker (a person, not an agent acting alone) approves. The
   status becomes `accepted` or `rejected` (`adrctl -C <worktree> status ID accepted
   --decision-makers <names>`), and the PR merges. CI in the ADR repo fails while a
   changed ADR is still `proposed`, unless the PR has the `publish-proposed` label.
6. **Index**: a workflow on `main` regenerates `<dir>/README.md`. Proposals never
   touch the index, which avoids merge conflicts.
7. **Tidy**: `cleanup` removes worktrees whose branches have merged.

Status changes to existing ADRs (deprecate, supersede, reject a stale proposal) use
the same flow: `status` creates an `adr/update-NNNN-<status>` worktree, then `submit`.

## Decision packs (import and export)

A **decision pack** is a set of ADRs a team can adopt: decisions every team of a kind
must make (for example the `decision-record` items of the sourcerer production-readiness
checklist), or a platform team's defaults. A pack is a JSON-ADR v1 document, the
interchange format of [adrs](https://github.com/joshrotenberg/adrs), so one file serves
adrctl, adrs and anything else that reads the format.

- **Where packs live:** any JSON-ADR file, a directory or repository containing
  `pack.json` or `adr-pack/pack.json`, or a git URL (`--ref` picks a branch, tag or
  commit; `--pack-path` a file inside it). `adrctl import SOURCE --list` shows the
  entries and which are already adopted.
- **Importing adopts nothing by itself.** Every imported entry becomes a `proposed` ADR
  with the next free number, through the usual worktree, branch and PR when the ADR
  repository is shared. Open questions arrive with their options and checkable
  Confirmation rules; the team writes the decision. Decision makers are never copied
  from the pack.
- **Provenance:** `source`, `source-pack` and `source-hash` record where an ADR came from.
  Importing again skips entries already adopted, including ones still pending on an
  unmerged proposal branch.
- **Upstream changes:** `adrctl import SOURCE --check` compares adopted ADRs with the
  pack and exits 1 when an entry changed or disappeared. Update an undecided proposal;
  for an accepted decision, decide whether the change warrants a superseding ADR.
- **Making a pack:** `adrctl export --output pack.json --name <org>/<name>` writes the
  repository's ADRs (filter with `--status` or ADR ids). `repos`/`paths` travel in a
  `Scope` custom section, since JSON-ADR has no field for them.

## Agent instruction files (AGENTS.md / CLAUDE.md)

Agents load their instruction files in every session, but run skills only when they
think to. `adrctl agents` writes the accepted ADRs that govern the repository into a
generated block there, one line each: the title, the first Confirmation rule, a link to
the full ADR, and the paths it applies to.

- It updates the AGENTS.md and/or CLAUDE.md that exist (or `--file NAME`). Text outside
  the `<!-- adrctl:decisions:start/end -->` markers is never touched, and a damaged
  block is reported, not guessed at.
- `--nested` puts path-scoped ADRs into instruction files in the directories they
  govern (`src/db/CLAUDE.md` for `src/db/**`), where agents see them when they work there.
- `--check` exits 1 when a block is stale; the code-repo CI template runs it as a warning.
- The reverse direction, rules written by hand in the instruction file that should be
  decisions, needs judgment: the `adr-reconcile` skill handles it.

## Working with other ADR tools

| Tool | What adrctl does |
| --- | --- |
| MADR 4 (no tool) | Native format. Front matter stays plain `key: value` lines. |
| adrs | Reads `.adr-dir` / `adrs.toml` for the directory. Writes `number` into front matter, without which adrs skips a MADR file. `adrs import json` (0.12) keeps only context, decision and consequences, and accepts consequences only as a string (`adrctl export --adrs-compat`); importing a pack with `adrctl import` keeps options and Confirmation rules, in files adrs still reads. |
| adr-tools | Reads `.adr-dir`. Its Nygard files have no front matter; adrctl lists them but writes MADR, so prefer `adr new` there and fill it in by hand. |
| log4brains | Detected (`.log4brains.yml`). It names files by date and keeps metadata in bullets, which adrctl does not write; use `log4brains adr new` there. |
| Backstage, Structurizr | Read `NNNN-*.md` MADR files with front matter, which is what adrctl writes. |

`adrctl detect` reports which of these a repository uses.

## Configuration

Resolution order, last wins: user config (`adrctl where` prints its path), the
nearest `.adr.json`, `ADRCTL_*` environment variables, then command-line flags. The
repository location (`repo` or `path`) is taken as a unit from the highest source that
sets either, so a `path` in user config never overrides a project's `repo`.

`.adr.json` in a **code repository** that uses a shared ADR repo:

```json
{ "repo": "git@github.com:acme/architecture-decisions.git", "branch": "main", "dir": "decisions", "project": "payments-service" }
```

`.adr.json` in the **ADR repository itself**, or in a code repo that keeps its own ADRs:

```json
{ "dir": "decisions" }
```

Environment variables: `ADRCTL_REPO`, `ADRCTL_PATH` (use an existing checkout instead
of the cache, which is useful in CI), `ADRCTL_DIR`, `ADRCTL_BRANCH`, `ADRCTL_PROJECT`,
`ADRCTL_OFFLINE=1`, `ADRCTL_CACHE`, `ADRCTL_MAX_AGE` (seconds between automatic
fetches, default 300), `ADRCTL_TIMEOUT` (seconds before a git or gh call is abandoned,
default 600). Without a terminal, adrctl sets `GIT_TERMINAL_PROMPT=0` so git fails
instead of waiting for credentials nobody can type; configure a credential helper.
