---
name: adr-reconcile
description: Reconcile a repository's agent instruction files (AGENTS.md, CLAUDE.md) with its ADRs. Keeps a generated block of the governing decisions in those files, and finds hand-written rules there that are really undocumented decisions, contradict an accepted ADR, or describe a superseded one. Use when the user asks to sync, reconcile or check AGENTS.md/CLAUDE.md against ADRs, after ADRs are accepted or superseded, when setting up ADRs in a repository, or when `adrctl agents --check` fails in CI.
argument-hint: "[--nested]"
allowed-tools:
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" agents --check *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs agents --check *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" search *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs search *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" show *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs show *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" relevant *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs relevant *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" list *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs list *)'
---

# Reconcile agent instructions with ADRs

Request: $ARGUMENTS

`adrctl` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs"` (Node 20+). If
`${CLAUDE_PLUGIN_ROOT}` was not substituted, the script is `../../scripts/adrctl.mjs`
relative to this file. Background: "Agent instruction files" in
`${CLAUDE_PLUGIN_ROOT}/reference/conventions.md`.

Instruction files are loaded into every agent session; ADRs are where decisions are
argued and approved. They drift in both directions, and this skill closes both gaps:

| Drift | Fix |
| --- | --- |
| An accepted ADR the instruction file does not mention | Mechanical: the generated block |
| A hand-written rule no ADR backs | Judgment: propose an ADR, or leave it as a convention |
| A hand-written rule that contradicts an accepted ADR, or describes a superseded one | Judgment: flag it; a person decides |

## 1. The generated block (ADRs into instruction files)

Run `adrctl agents --check --json`.

- Up to date: say so and continue with step 2.
- Stale or missing: show the user what `adrctl agents` would change (the decisions it
  lists), and with their OK run `adrctl agents` (add `--nested` if the user wants
  path-scoped decisions in instruction files next to the code they govern, or the
  repository already has such files). Commit the result with the user's agreement.
- No AGENTS.md or CLAUDE.md: ask which the team uses, then `adrctl agents --file <name>`.

Never edit inside the `<!-- adrctl:decisions:start/end -->` block by hand; edit the
ADRs and regenerate.

## 2. Hand-written rules (instruction files into ADRs)

Read the instruction files' hand-written parts (everything outside the generated
block, in every AGENTS.md / CLAUDE.md the repository has). Sort each instruction:

- **Decision**: picks between real alternatives and constrains future work ("use pnpm
  in `web/`", "never fall back to npx at runtime", "all money is integer cents").
- **Convention**: style or workflow with no real alternative weighed ("run `npm test`
  before pushing", "write commit messages in the imperative").
- **How-to**: commands, file locations, explanations.

For each decision, `adrctl search <key words>` (and `adrctl show` the hits):

- **Backed by an accepted ADR**: fine. Suggest trimming the hand-written copy to a
  pointer if it duplicates the generated block.
- **Contradicts an accepted ADR**, or restates one that is `superseded`/`deprecated`:
  report it with both quotes (instruction file line, ADR rule). Do not pick a winner;
  the user decides whether the file or the decision is out of date (the latter means a
  superseding ADR).
- **No ADR**: list it as an undocumented decision. Offer to draft ADRs for the ones
  that matter, using the adr-author skill, which records the rationale the instruction
  file usually lacks.

## 3. Report

```markdown
## Agent instructions vs ADRs

Generated block: up to date | updated (N decisions) | missing in AGENTS.md

### Contradictions
- CLAUDE.md:42 "Use yarn for installs" vs ADR-0007 (accepted) "pnpm is the only package
  manager". Which one is current?

### Undocumented decisions
- CLAUDE.md:18 "Never fall back to npx at runtime": a real choice with trade-offs; worth an ADR.

### Fine
- 6 conventions and how-tos, 3 rules already backed by ADRs.
```

Never rewrite hand-written instructions on your own. Propose exact edits and apply them
only when the user agrees.
