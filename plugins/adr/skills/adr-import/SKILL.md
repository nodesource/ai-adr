---
name: adr-import
description: Adopt a decision pack, a ready-made set of ADRs such as the decisions every production Node.js team must make (sourcerer's checklist pack) or a platform team's defaults, into the team's ADRs as proposals. Also checks adopted ADRs against later versions of the pack, and exports this repository's ADRs as a pack (JSON-ADR) for other teams or for adrs. Use when the user asks to import, adopt or seed ADRs from a pack, checklist, template set, another repository or a JSON-ADR file; asks which recommended decisions are still open; or wants to share or export ADRs.
argument-hint: "[pack source] [entries]"
allowed-tools:
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" detect *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs detect *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" where *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs where *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" import * --list *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs import * --list *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" import * --check *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs import * --check *)'
---

# Import a decision pack

Request: $ARGUMENTS

`adrctl` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs"` (Node 20+). If
`${CLAUDE_PLUGIN_ROOT}` was not substituted, the script is `../../scripts/adrctl.mjs`
relative to this file. Background: "Decision packs" and "Working with other ADR tools" in
`${CLAUDE_PLUGIN_ROOT}/reference/conventions.md`.

A decision pack is a JSON-ADR file of ADRs a team can adopt. Importing never adopts a
decision by itself: every entry arrives as a `proposed` ADR, and the team decides
through the usual review. Say this to the user, because "import the baseline" can
sound like "make these our decisions".

## 1. Find the pack and where it goes

- **The pack:** a JSON-ADR file, a directory or repository containing `pack.json` or
  `adr-pack/pack.json`, or a git URL (`--ref <tag>` to pin a version, `--pack-path` for
  another file). If the user names something vague ("the sourcerer checklist"), ask
  for the location rather than guessing.
- **The destination:** `adrctl detect --json` and `adrctl where --json`.
  - adrctl configured (shared repository or local `.adr.json`): import there.
  - Plain MADR files, or adrs: `adrctl import` writes MADR files into the directory the
    repository already uses (it reads `.adr-dir` and `adrs.toml`), with the `number`
    front matter adrs needs. Prefer this to `adrs import json`, which (adrs 0.12)
    drops the options and Confirmation rules that make a pack useful.
  - adr-tools or log4brains: adrctl does not write their formats. Create each entry with
    that tool (`adr new "<title>"`, `log4brains adr new`) and fill it from
    `adrctl import <pack> --select <entry> --dry-run`.
  - Nothing yet: run the adr-setup skill first, so the team chooses shared or local ADRs.

## 2. Choose entries with the user

Run `adrctl import <pack> --list`. It shows each entry and whether it is already
adopted (as an ADR, or pending on someone's unmerged proposal branch). Present the
entries that are not adopted, with one line on why each might matter here, and let the
user pick. Default to the ones that clearly apply; skip entries that do not fit the
repository (for example a multi-tenancy decision for a single-tenant service), and say
which you skipped and why.

## 3. Import

```
adrctl import <pack> --select <number|title|source id>,... --json
```

- Shared ADR repository: the result names a worktree and branch (`adr/import-<pack>`).
- Local ADRs: files are written into the working tree.
- Use `--dry-run` first if the user wants to see the files before anything is written.

## 4. Complete and propose

Each imported ADR has the pack's context, options and Confirmation rules, and an empty
decision. Help the team fill it in, one ADR at a time, with the adr-author skill's
guidance:

- Choose an option and justify it in `## Decision Outcome`; record real consequences.
- Rename the title from the question to the decision ("Use pnpm as the only package
  manager").
- Tighten Confirmation rules to this repository (actual paths, tools).
- Set `repos`/`paths`, `decision-makers` and `tags` for this team.
- An entry the team does not want can be withdrawn by deleting its file before
  submitting, or recorded as `rejected` with the reason.

Then, with the user's OK: `adrctl -C "<worktree>" submit` (shared), or commit the files
with the related change (local). Acceptance stays with the decision makers.

## Later: keeping up with the pack

`adrctl import <pack> --check` lists adopted ADRs whose pack entry has changed or gone
(exit 1), plus entries not yet adopted. For a changed entry:

- still `proposed`: compare with `adrctl import <pack> --select <entry> --dry-run` and
  update the proposal;
- `accepted`: summarize what changed and ask whether it warrants a superseding ADR
  (adr-author with `--supersedes`). Never rewrite an accepted ADR.

## Exporting a pack

`adrctl export --output pack.json --name <org>/<name> [--status accepted] [IDs...]`
writes JSON-ADR v1. Give `--base-url <browsable URL of the ADR directory>` so each entry
links back to its source. For a team that will run `adrs import json`, add
`--adrs-compat` (adrs 0.12 accepts consequences only as a string, which the JSON-ADR
schema does not allow).
