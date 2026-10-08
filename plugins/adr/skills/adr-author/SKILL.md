---
name: adr-author
description: Propose a new Architecture Decision Record (ADR) to the team's shared ADR repository. Checks for existing and in-flight decisions, drafts the ADR in MADR format with scope and checkable confirmation rules, and opens a pull request for the team to decide on. Use when the user asks to write, create, propose, record or document an architecture decision or ADR, when a design discussion reaches a decision worth recording, or when a review finds an undocumented architectural decision.
argument-hint: "[decision title or topic]"
---

# Propose an ADR

Decision: $ARGUMENTS

`adrctl` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs"` (Node 20+). If `${CLAUDE_PLUGIN_ROOT}` was not substituted, the
script is `../../scripts/adrctl.mjs` relative to this file. Format details are in
`${CLAUDE_PLUGIN_ROOT}/reference/conventions.md`.

## 1. Is this ADR-worthy?

Write an ADR when the decision is architecturally significant: it is hard or costly to
reverse, it constrains other teams or repositories, it picks between real alternatives,
or people will later ask "why did we do it this way?". Typical examples: choosing a
data store, framework, protocol or cloud service; service boundaries; cross-cutting
patterns such as error handling, observability or auth; security and compliance
posture; build and deploy strategy.

Skip it for bug fixes, local refactors, routine upgrades, and choices that are trivially
reversible. If unsure, say why you think it does or does not warrant an ADR, and let the
user decide.

## 2. Check what already exists

Run these together:

- `adrctl search <key concepts> --json`
- `adrctl pending --json`
- `adrctl relevant <files the decision governs> --json`, if known

Then decide:

- An **accepted** ADR already covers it: this is a change of decision. Draft a new ADR
  with `--supersedes <ID>` and explain in the Context what changed since the original.
  Never edit the accepted ADR's substance.
- A **pending** proposal covers it: tell the user, and suggest contributing to that PR
  (`gh pr list --head <branch>` in the ADR repo) instead of opening a competing one.
- A **rejected** ADR covers it: the new proposal must say what is different now.

## 3. Gather the content

You need the following. Take as much as possible from the conversation, the code and
linked tickets, and ask the user only for what you cannot infer, in one batched
question:

- The problem and its context (2-4 sentences, neutral, with links)
- Decision drivers: the qualities and constraints that matter
- At least two real options, each with honest pros and cons. Include "do nothing" or
  "status quo" when it is a real option.
- The chosen option and why, tied back to the drivers
- Consequences, good and bad
- **Confirmation rules**: concrete, verifiable rules that code review can check (see
  "Writing good Confirmation rules" in the conventions reference). This is what makes
  the ADR enforceable by agents, so put effort here.
- Scope: `repos` (which repositories; `*` for all), `paths` (globs within them, or none
  for the whole repo), and `tags` (reuse existing tags; see `adrctl list --json`).
  `paths` must cover the code the Confirmation rules constrain, not just where the
  subject lives. "Handlers never build SQL" governs the handlers' directory too.
- Decision makers: who decides. Ask, and never invent names.

If the decision is not actually made yet, that is fine. The ADR can propose an option
and the PR is where the team decides. Say so in the Context.

## 4. Create the draft

```
adrctl new "<Title stating the decision>" --tags a,b --repos "payments-*" --paths "src/db/**" --decision-makers alice,bob [--supersedes ADR-0007] [--related ADR-0012] --json
```

The title should state the decision, not just the topic: "Use PostgreSQL for
transactional data", not "Database". The command allocates the next free number and,
with a shared ADR repo, creates a git worktree on branch `adr/NNNN-slug` from the latest
`main`. The JSON gives `file` and `worktree`. With `--supersedes`, the old ADR in the
same worktree is already marked `superseded`.

In local mode (ADRs inside the code repo) the file is written into the working tree,
and you commit it together with the related code change instead of using `submit`.

## 5. Write it

Edit `file` and replace every template comment with real content. Keep `status:
proposed`. Only the decision makers move it to `accepted`, through review. Keep it
tight: one or two screens, plain language, no marketing. Steelman the options you did
not choose.

Then run `adrctl -C "<worktree>" validate`. Errors about the new ADR must be fixed. An
error saying a superseding ADR "must be accepted before this supersession can merge" is
expected while the proposal is under review.

## 6. Confirm, then submit

Show the user the full draft, or a summary plus the file path, and ask whether to open
the pull request. Pushing to the shared repository is visible to the whole team.

```
adrctl -C "<worktree>" submit --json [--draft] [--reviewer <github-user-or-team>]
```

`submit` validates, commits, pushes, and opens a PR with `gh` (title `ADR-NNNN:
<title>` and a body with a review checklist). If someone else claimed the same number
first, it renumbers automatically and reports it. Without `gh`, it pushes and returns
`compare_url` (when the git host prints one). Give that to the user to open the PR.

## 7. Hand off

Report the ADR id, PR URL and worktree path. Explain next steps: reviewers discuss on
the PR, then a decision maker sets the status to `accepted` or `rejected` and the PR
merges. The adr-lifecycle skill handles feedback rounds and the final status change.
