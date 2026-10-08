---
name: adr-setup
description: Set up Architecture Decision Records (ADRs) for a team or a repository. Detects existing ADR tooling, then either creates a shared ADR git repository and connects code repositories to it with .adr.json, or sets up ADRs kept inside one repository. Adds the generated decisions block to AGENTS.md/CLAUDE.md, CI checks, and onboards teammates. Use when the user asks to set up, initialise, bootstrap, connect or configure ADRs, an ADR repository or decision records for a repo or team, or when another adr skill reports that no ADR repository is configured.
argument-hint: "[init <dir> | connect <git-url>]"
---

# Set up team ADRs

Request: $ARGUMENTS

Read `${CLAUDE_PLUGIN_ROOT}/reference/conventions.md` (sections "Configuration" and "Team
workflow") if you need background.

`adrctl` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs"` (Node 20+). If `${CLAUDE_PLUGIN_ROOT}` was not
substituted (non-Claude agents), the script is `../../scripts/adrctl.mjs` relative to
this file.

## 1. Find out where things stand

Run `adrctl detect --json` and `adrctl where --check --json` in the current repository
and tell the user what they found: ADR tooling and directories already in use (adrctl,
adrs, adr-tools, log4brains, plain MADR files), the mode adrctl would use, and how many
ADRs exist.

**Respect what is there.** If the repository already uses another tool, keep it: adrctl
reads its directory (`.adr-dir`, `adrs.toml`) and its MADR files, and the other adr
skills work alongside. Never migrate ADRs to another format or tool unless the user asks.

If nothing exists, ask one question: **should decisions be shared across several
repositories, or kept in this one?** Then pick the path:

| Situation | Path |
| --- | --- |
| Shared across repos, and the team has no ADR repository yet | A, then B for each code repo |
| Shared across repos; an ADR repository exists, this repo is not connected | B |
| This repository only | C |
| Already connected | Confirm with the user, then offer B4-B5 if they are missing |

If it is unclear whether the team already has an ADR repository, ask. Do not create a
second one.

## A. Create the shared ADR repository

1. Ask for the repository location and name (default `architecture-decisions`), the
   GitHub org, and who the decision makers are (a team handle for CODEOWNERS).
2. Scaffold it: `adrctl init <dir>`. This writes the README, `decisions/` with
   ADR-0001 (the process itself), a PR template, CODEOWNERS, CI workflows and a vendored
   `tools/adrctl.mjs`, and runs `git init`.
3. Edit the placeholders: `YOUR-ORG` in `.github/CODEOWNERS` and
   `.github/workflows/adr-agent-review.yml`, and the decision makers in ADR-0001. Run
   `adrctl -C <dir> validate --strict` and `adrctl -C <dir> index`.
4. Show the user the file list. **Ask before** creating the remote and pushing, for
   example `gh repo create <org>/<name> --private --source <dir> --push`, after an
   initial commit.
5. Recommend these branch protection settings on `main` (the user or an org admin
   applies them): require a pull request, require review from Code Owners, require the
   "ADR format and consistency" and "ADR decision reached" checks, and require branches
   to be up to date before merging. The last one makes CI re-check number collisions.
6. If the optional agent review workflow stays, the repo needs an `ANTHROPIC_API_KEY`
   secret. Otherwise delete `adr-agent-review.yml`.

## B. Connect a code repository

1. `adrctl connect <git-url-of-adr-repo>` writes `.adr.json` at the repository root and
   checks that the ADR repo can be cloned with the user's git credentials. Add
   `--project <name>` if the repo's `origin` name is not how ADRs refer to it in `repos`.
2. Run `adrctl relevant` and show the user which decisions already apply to this repo.
3. Commit `.adr.json` with the user's agreement. It is how teammates' agents find the
   ADRs.
4. Agent instructions: run `adrctl agents` to write the generated decisions block into
   the repository's `AGENTS.md` and/or `CLAUDE.md` (`--file <name>` creates one if
   neither exists; ask which the team uses). Show the diff first. The adr-reconcile
   skill keeps it current and checks hand-written rules against the ADRs. For agents
   without adrctl, `${CLAUDE_PLUGIN_ROOT}/templates/code-repo/AGENTS-snippet.md` is a
   static alternative.
5. CI (optional, ask): copy
   `${CLAUDE_PLUGIN_ROOT}/templates/code-repo/.github/workflows/adr-check.yml` into the
   repo, and set `ADR_REPO`. Explain the secrets it needs: `ADR_REPO_TOKEN` if the ADR
   repo is private, and `ANTHROPIC_API_KEY` for the optional agent review job. It also
   warns when the decisions block in AGENTS.md/CLAUDE.md is out of date.

## C. ADRs inside this repository only

No tool is required: ADRs are MADR 4 files in `docs/decisions` (MADR's own convention),
readable by Backstage, Structurizr and adrs as well as adrctl. Write `.adr.json`
containing `{"dir": "docs/decisions"}` (or the directory the user prefers) so every
agent finds them. Create the first ADRs with the adr-author skill (`adrctl new` writes
into the working tree, with no separate branch), or seed them from a decision pack with
the adr-import skill. Add the decisions block (B4). Use `adrctl validate` in CI; the
index workflow from `templates/adr-repo/.github/workflows/` can be adapted.

If the team prefers a dedicated CLI for local ADRs, adrs (`cargo install adrs`, or its
release binaries) is maintained and reads the same files; the adr skills keep working.

## Onboard teammates

Give the user these snippets to share:

- Install the plugin: `/plugin marketplace add nodesource/ai-adr`, then
  `/plugin install adr@ai-adr`.
- Or pre-configure the plugin for everyone in the code repo's `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "ai-adr": { "source": { "source": "github", "repo": "nodesource/ai-adr" } }
  },
  "enabledPlugins": { "adr@ai-adr": true }
}
```

- Each teammate needs git read access to the ADR repo (and write access to push
  proposal branches), plus the `gh` CLI authenticated if agents should open PRs.

## Rules

- Never push, create remote repositories, or change branch protection without the
  user's explicit go-ahead.
- Do not overwrite an existing `.adr.json`, `AGENTS.md` or workflow. Merge into it, and
  show the diff.
