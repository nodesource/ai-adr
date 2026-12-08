# ai-adr

Agent skills that let a team build, share and enforce **Architecture Decision Records**
(ADRs) together. The ADRs live in a git repository that every team member's agent can
query, propose to and review against.

- **One shared ADR repository** of plain [MADR 4](https://adr.github.io/madr/) Markdown
  files. Front matter says which repositories and paths each decision governs.
- **Skills** for Claude Code (and other agents that read `SKILL.md`): consult ADRs
  before designing, propose new ones as pull requests, manage their lifecycle, and
  review code and proposals against them.
- **`adrctl`**: one dependency-free Node.js CLI (TypeScript, bundled to a single file) that does the deterministic work, such as
  syncing, scoping, numbering, worktrees, validation, indexing and PRs, so agents behave
  the same on every machine and in CI.
- **CI templates**: validation and a merge gate for the ADR repo; a "governing ADRs"
  comment and an optional agent review for code repos.
- **Decision packs**: ready-made sets of ADRs (for example the decisions every
  production Node.js team must make, from sourcerer's checklist) that a team adopts as
  proposals, in JSON-ADR, the interchange format the adrs tool also reads and writes.
- **Agent instruction files**: a generated block keeps the governing decisions in each
  repository's AGENTS.md / CLAUDE.md, which agents load in every session.

ADRs can also live inside a single repository (`docs/decisions`, no shared repository);
the same skills work there, and alongside MADR files written by other tools.

```
 code repo A ─┐  .adr.json → { "repo": "git@github.com:acme/architecture-decisions.git" }
 code repo B ─┼──────────────────────────────┐
 code repo C ─┘                              ▼
   agent + adr skills ── adrctl ──► cached clone + one worktree/branch per proposal
                                             │  submit → push adr/NNNN-slug → PR
                                             ▼
                          architecture-decisions (shared repo)
                          decisions/0001-…md … NNNN-…md   CI: validate, decision gate, index
```

## Skills

| Skill | Use it when | What it does |
| --- | --- | --- |
| `adr-setup` | "Set up ADRs for the team / this repo" | Scaffolds the shared ADR repo, connects code repos (`.adr.json`), adds agent instructions and CI, and onboards teammates |
| `adr-consult` | Planning or changing anything architectural; "what did we decide about X?" | Finds governing ADRs (path scoping + search + in-flight proposals), applies them, and stops on conflicts |
| `adr-author` | "Write an ADR for…"; a decision was just made; a review found an undocumented decision | Checks for duplicates, drafts MADR with checkable Confirmation rules and scope, and opens a PR after confirmation |
| `adr-lifecycle` | Accept, reject, deprecate, supersede, address PR feedback, fix collisions | Status changes and edits through branches and PRs. Acceptance stays a human decision |
| `adr-review` | Any code or PR review | Checks the diff against accepted ADRs' Confirmation rules. Reports violations with `file:line`, plus undocumented decisions |
| `adr-review-proposal` | Reviewing an ADR PR | Checks quality, enforceability, scope and conflicts with existing decisions. Never approves |
| `adr-import` | "Adopt the production-readiness decisions"; "import this pack"; "share our ADRs" | Imports decision-pack entries as proposals, checks adopted ADRs against later pack versions, exports packs |
| `adr-reconcile` | "Sync CLAUDE.md with our ADRs"; after decisions change | Keeps the generated decisions block current, and flags hand-written rules that are undocumented decisions or contradict an ADR |

`adr-review` returns a self-contained "ADR compliance" section, so it can run alone
(`/adr:adr-review origin/main`), inside a broader review, or in CI.

## Quick start

**1. Install the plugin** (each teammate, or pre-configure it per repo; see step 3):

```
/plugin marketplace add nodesource/ai-adr
/plugin install adr@ai-adr
```

**2. Create the shared ADR repository** (once per team). Ask your agent to "set up a
shared ADR repository", or run it yourself:

```sh
node plugins/adr/scripts/adrctl.mjs init architecture-decisions
cd architecture-decisions && git add -A && git commit -m "Initial ADR repository"
gh repo create YOUR-ORG/architecture-decisions --private --source . --push
```

Then protect `main`: require PRs, Code Owner review, and the "ADR format and
consistency" and "ADR decision reached" checks, and require branches to be up to date.

**3. Connect each code repository.** Ask your agent to "connect this repo to our ADRs",
or run:

```sh
adrctl connect git@github.com:YOUR-ORG/architecture-decisions.git   # writes .adr.json
```

Commit `.adr.json`, then put the governing decisions where every agent sees them:

```sh
adrctl agents          # writes a generated block into AGENTS.md and/or CLAUDE.md
```

To enable the plugin for everyone working in the repo, add this to
`.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "ai-adr": { "source": { "source": "github", "repo": "nodesource/ai-adr" } }
  },
  "enabledPlugins": { "adr@ai-adr": true }
}
```

## Day to day

| You say | What happens |
| --- | --- |
| "Add a Redis cache for order lookups" | `adr-consult` finds ADRs on caching and data access and flags conflicts before coding |
| "Why do we use the outbox pattern?" | Answers from the ADR, with its id and rationale |
| "Write an ADR: we're moving domain events to Kafka" | `adr-author` checks pending proposals, drafts ADR-00NN with scope and Confirmation rules, shows you the draft, then opens a PR |
| "Address the review comments on the Kafka ADR" | `adr-lifecycle` reads the PR comments, edits the proposal's worktree, and pushes |
| "The architecture group accepted ADR-0042" | Sets `accepted`, records the decision makers, validates strictly, and pushes. A person merges |
| "Review this branch against our ADRs" | `adr-review` reports violations, clarifications and undocumented decisions |
| "Which production-readiness decisions haven't we made yet?" | `adr-import` lists the pack's entries, imports the ones you pick as proposals, and helps fill them in |
| "Our CLAUDE.md says to use yarn; is that still right?" | `adr-reconcile` checks it against the ADRs and refreshes the generated block |

## How collaboration works

- **No clobbering.** Proposals are made in per-proposal git worktrees of a cached clone,
  on branches named `adr/NNNN-slug`. Your own checkouts are never touched.
- **Numbering races are handled.** `new` allocates past every number on `main` and every
  `adr/NNNN-*` branch on the remote. `submit` re-checks just before the first push and
  renumbers if someone got there first. CI catches anything left, and `renumber` fixes
  it.
- **Visibility.** `adrctl pending` lists everyone's in-flight proposals, so agents join
  an existing discussion instead of duplicating it.
- **Decisions are made by people.** The PR is the discussion. CI in the ADR repo fails
  while a changed ADR is still `proposed` (unless it is labelled `publish-proposed`).
  The skills never self-approve.
- **No index conflicts.** Proposals never touch the index. A workflow regenerates
  `decisions/README.md` after merge.
- **Supersession is consistent.** `validate` requires both directions of a
  supersession link, and requires the replacement to be accepted.

## CI

| Where | Workflow | What it does |
| --- | --- | --- |
| ADR repo | [`adr-validate.yml`](plugins/adr/templates/adr-repo/.github/workflows/adr-validate.yml) | `adrctl validate --strict`, plus a "decision reached" merge gate |
| ADR repo | [`adr-index.yml`](plugins/adr/templates/adr-repo/.github/workflows/adr-index.yml) | Regenerates the index on `main` |
| ADR repo | [`adr-agent-review.yml`](plugins/adr/templates/adr-repo/.github/workflows/adr-agent-review.yml) | Optional: Claude runs `adr-review-proposal` on ADR PRs |
| Code repos | [`adr-check.yml`](plugins/adr/templates/code-repo/.github/workflows/adr-check.yml) | Deterministic "ADRs governing this change" PR comment, a warning when the AGENTS.md/CLAUDE.md decisions block is stale, plus an optional Claude `adr-review` |

The code-repo workflow checks out the ADR repo next to the code and uses its vendored
`tools/adrctl.mjs`, so CI needs no plugin install and no `npm install` for the deterministic part.

## adrctl

Written in TypeScript (`src/`) and bundled by esbuild into one file with no runtime
dependencies: [`plugins/adr/scripts/adrctl.mjs`](plugins/adr/scripts/adrctl.mjs). It
needs Node.js 20+ and `git` (plus `gh` to open pull requests). Inside the plugin, skills
call `node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs"`. Elsewhere:

```sh
npx github:nodesource/ai-adr --help                       # run without installing
npm install -g github:nodesource/ai-adr && adrctl --help  # or install the `adrctl` command
```

Commands: `where`, `sync`, `list`, `show`, `search`, `relevant`, `pending`, `new`,
`submit`, `status`, `worktree`, `checkout`, `validate`, `index`, `renumber`, `cleanup`,
`connect`, `init`, `import`, `export`, `detect`, `agents`. The format, scoping rules, lifecycle and configuration are documented in
[`plugins/adr/reference/conventions.md`](plugins/adr/reference/conventions.md).

## Decision packs and other ADR tools

A decision pack is a JSON-ADR v1 document: the interchange format of
[adrs](https://github.com/joshrotenberg/adrs), the only ADR format with both an
importer and an exporter in the wild. `adrctl import <file | dir | git URL>` adopts
entries as `proposed` ADRs (with provenance, so re-importing skips them and
`import --check` reports upstream changes); `adrctl export` writes a repository's ADRs
as a pack. Details: "Decision packs" in the conventions reference.

Tested against adrs 0.12.1 itself:

- adrs imports adrctl's export, and reads the MADR files adrctl writes. adrctl writes
  the `number` front matter adrs needs; without it adrs silently skips a MADR file.
- adrs's `import json` keeps only context, decision and consequences, and accepts
  consequences only as a string, which its own schema forbids: `adrctl export
  --adrs-compat` writes that form. To bring a pack into an adrs repository with its
  options and Confirmation rules, use `adrctl import`, which writes into the directory
  adrs uses (`.adr-dir` / `adrs.toml`).
- adrctl imports adrs's exports as they are (a string `consequences`, capitalized
  statuses).

`adrctl detect` reports what a repository already uses (adrctl, adrs, adr-tools,
log4brains, plain MADR) so setup can respect it.

## Other agents

The skills are plain `SKILL.md` files. Agents that support the format (Codex, Copilot
CLI, Cursor, OpenCode and others) can load `plugins/adr/skills/*`. Outside Claude Code,
`${CLAUDE_PLUGIN_ROOT}` is not substituted. The skills tell the agent to fall back to
`../../scripts/adrctl.mjs` or an installed `adrctl`. For agents without skills support,
the [`AGENTS-snippet.md`](plugins/adr/templates/code-repo/AGENTS-snippet.md) plus
`adrctl` covers the essentials.

## Alternatives considered

I surveyed existing open-source ADR tooling (October 2026) before building this. Several
good projects bring ADRs to AI agents, but all of them assume **ADRs live inside each
code repository** (`docs/adr`). None covers the core requirement here: one shared
decision repository that many code repositories and many people's agents consult and
contribute to through PRs.

| Project | What it offers | Fit |
| --- | --- | --- |
| [adrkit](https://github.com/mbeacom/adrkit) (Apache-2.0, pre-1.0) | Typed MADR superset with `affects` globs, `adr explain <path>`, lint, an ARB approval queue, a read-only MCP server, and a PR-comment Action | Closest in spirit (scoping plus governance). Per-repo corpus; Node 22+ |
| [adr-kit](https://github.com/rvdbreemen/adr-kit) (MIT, pre-1.0) | Deterministic enforcement rules (`forbid_import`, `forbid_pattern`), pre-commit and CI judge, guided authoring, MCP; plugins for Claude Code, Codex, Copilot and OpenCode | Strongest **enforcement**. Per-repo; worth pairing with this for mechanically checkable rules |
| [adrs](https://github.com/joshrotenberg/adrs) (MIT/Apache, Rust) | Mature CLI for Nygard and MADR, linking, doctor, built-in MCP server | Good single-repo CLI. No team or shared-repo workflow |
| [AdrMcp](https://github.com/Atypical-Consulting/AdrMcp) (.NET) | MCP tools to search, draft, validate and supersede, with preview-by-default writes | Per-repo, MCP only |
| [log4brains](https://github.com/thomvaill/log4brains) | Publishes ADRs as a static website | Publishing only. Little recent activity |
| Community `SKILL.md` ADR skills (for example [ECC](https://github.com/affaan-m/ECC/blob/main/skills/architecture-decision-records/SKILL.md), [wshobson/agents](https://github.com/wshobson/agents/blob/main/plugins/documentation-generation/skills/architecture-decision-records/SKILL.md)) | Prompts for writing ADRs into `docs/adr` | Authoring only. No sharing, review or enforcement |

**Why build rather than adopt:** the multi-repo, multi-agent collaboration layer
(shared store, per-proposal worktrees, number-race handling, pending visibility, PR
merge gate, and cross-repo scoping by `repos` plus `paths`) is the part none of these
provide, and it is the part this repo implements. Everything else is deliberately
standard:

- Files are plain MADR 4, so MADR-aware tools and humans can read them.
- If you want **deterministic** enforcement on top of LLM review, adr-kit's
  enforcement rules or adrkit's `affects`-based PR comments could run against a checkout
  of the shared ADR repo. That needs CI glue, because both expect a local `docs/adr`.
- If the team later prefers per-repo ADRs, set `.adr.json` to `{"dir": "docs/adr"}` and
  the same skills work locally.

## Design notes and limitations

- Front matter parsing is a deliberately small YAML subset: flat keys, scalars and
  lists. That keeps adrctl dependency-free. `validate` reports anything it cannot parse.
- `relevant` matches globs against file paths and repo names. It cannot know that a
  rule about "HTTP handlers" applies to a file it was not scoped to, so the skills also
  use `search`, and authors are told to scope `paths` to where rules are enforced.
- Compliance checking against Confirmation rules is done by the reviewing agent, so it
  is judgement, not proof. Write rules that are concrete, and automate the ones that
  can be automated (lint, import contracts, architecture tests).
- PR automation uses the GitHub CLI (`gh`). On other forges, `submit` pushes the branch
  and you open the merge request manually.
- The vendored `tools/adrctl.mjs` in an ADR repo does not auto-update. Re-copy it when
  you upgrade the plugin (`adrctl init --force` rewrites the scaffold files too, so copy
  just the one file).

## Development

Requires Node.js 22.18+ (tests run TypeScript directly via Node's type stripping).

```sh
npm install
npm run typecheck      # tsc (TypeScript 7), strict
npm test               # builds the bundle, then unit + multi-agent git workflow tests
claude plugin validate . && claude plugin validate ./plugins/adr
```

`plugins/adr/scripts/adrctl.mjs` is a build artifact that is committed, because the
plugin and the vendored ADR-repo copy must run without an install step. Edit `src/`,
run `npm run build`, and commit both. CI fails if the committed bundle is stale.

Layout:

```
.claude-plugin/marketplace.json     marketplace "ai-adr"
plugins/adr/
  .claude-plugin/plugin.json        plugin "adr"
  skills/<skill>/SKILL.md           eight skills
  scripts/adrctl.mjs                the bundled CLI (generated; also the npm `bin`)
  reference/conventions.md          format, scoping, lifecycle, config
  templates/adr-repo/               scaffold used by `adrctl init`
  templates/code-repo/              CI workflow and agent instructions for code repos
src/                                TypeScript sources of adrctl
  cli.ts, commands/*.ts             argument parsing and commands
  store.ts, adr.ts, frontmatter.ts  configuration, git store, ADR model, YAML subset
  jsonadr.ts, packs.ts              JSON-ADR conversion, pack sources
tests/adrctl.test.ts                node:test suite: core commands and team workflows
tests/interop.test.ts               JSON-ADR, packs, detect, agents (ADRS_BIN=... runs real adrs)
tests/fixtures/                     the JSON-ADR v1 schema, from adrs
scripts/build.mjs                   esbuild bundling
```

## License

[MIT](LICENSE), © NodeSource.
