---
name: adr-setup
description: Set up shared Architecture Decision Records (ADRs) for a team. Creates the shared ADR git repository, connects a code repository to it with .adr.json, adds agent instructions and CI checks, and onboards teammates. Use when the user asks to set up, initialise, bootstrap, connect or configure ADRs, an ADR repository or decision records for a repo or team, or when another adr skill reports that no ADR repository is configured.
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

Run `adrctl where --check --json` in the current repository and tell the user what it
found: the mode (`shared-cache`, `shared-path` or `local`), the ADR repo, and how many
ADRs exist. Then pick the path that fits:

| Situation | Path |
| --- | --- |
| The team has no ADR repository yet | A, then B for each code repo |
| An ADR repository exists; this code repo is not connected | B |
| The team wants ADRs inside this one repository only | C |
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
4. Agent instructions: append `${CLAUDE_PLUGIN_ROOT}/templates/code-repo/AGENTS-snippet.md`
   to the repo's `AGENTS.md` or `CLAUDE.md`, creating the file if neither exists.
   Show the diff first.
5. CI (optional, ask): copy
   `${CLAUDE_PLUGIN_ROOT}/templates/code-repo/.github/workflows/adr-check.yml` into the
   repo, and set `ADR_REPO` and the marketplace URL. Explain the secrets it needs:
   `ADR_REPO_TOKEN` if the ADR repo is private, and `ANTHROPIC_API_KEY` for the optional
   agent review job.

## C. ADRs inside this repository only

Write `.adr.json` containing `{"dir": "docs/adr"}`, or another directory the user
chooses. Create the first ADR with the adr-author skill (`adrctl new` writes into the
working tree, with no separate branch). Use `adrctl validate` in CI. The index workflow
from `templates/adr-repo/.github/workflows/` can be adapted.

## Onboard teammates

Give the user these snippets to share:

- Install the plugin: `/plugin marketplace add <org>/ai-adr`, then
  `/plugin install adr@ai-adr`.
- Or pre-configure the plugin for everyone in the code repo's `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "ai-adr": { "source": { "source": "github", "repo": "<org>/ai-adr" } }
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
