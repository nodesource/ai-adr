---
name: adr-lifecycle
description: Manage existing Architecture Decision Records (ADRs) in the team's shared ADR repository. Accepts or rejects proposals, deprecates or supersedes decisions, addresses review feedback on ADR pull requests, lists in-flight proposals, fixes number collisions, regenerates the index and cleans up merged worktrees. Use when the user asks to accept, approve, reject, deprecate, supersede, retire, update or renumber an ADR, respond to ADR PR comments, or check on ADR proposals.
argument-hint: "[ADR id] [action]"
---

# Manage ADRs

Request: $ARGUMENTS

`adrctl` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs"` (Node 20+). If `${CLAUDE_PLUGIN_ROOT}` was not substituted, the
script is `../../scripts/adrctl.mjs` relative to this file. Lifecycle rules are in
`${CLAUDE_PLUGIN_ROOT}/reference/conventions.md` under "Statuses and lifecycle".

## Ground rules

- **Deciding is a human act.** Set `accepted` or `rejected` only when the user is a
  decision maker, or says the decision makers have agreed (for example "the
  architecture group approved ADR-0042"). Record who decided with
  `--decision-makers`. If that is unclear, ask.
- **Accepted ADRs are immutable in substance.** Allowed edits: status, `date`,
  `superseded-by`, `related` links, More Information links, retrieval metadata
  (`tags`, `repos`/`paths` corrections) and typo fixes. Changing the decision or its
  Confirmation rules means a superseding ADR (adr-author skill).
- Every change to the shared repository goes through a branch and PR. Confirm with the
  user before `submit`, because it pushes.

## Where edits happen

- Proposals created by `adrctl new` live in a worktree under the adrctl cache, on
  branch `adr/NNNN-slug`. Find it in the `new` output, or run `adrctl checkout ADR-NNNN`,
  which prints the existing worktree or creates one.
- `adrctl -C <worktree> <command>` edits that worktree in place.
- `adrctl <command>` run from a code repository creates a fresh
  `adr/update-NNNN-<status>` worktree from `main` for status changes.

If a proposal's worktree is missing (for example, it was created on another machine),
recreate it from the pushed branch with `adrctl checkout ADR-0042` (or
`adrctl checkout adr/0042-use-kafka`). Do not use raw `git worktree add`: `checkout`
also restores the branch and directory settings that `submit` relies on.

## Operations

**See what is in flight:** `adrctl pending`, plus `gh pr list --repo <adr repo> --search
"ADR-"` for PR state and review status.

**Address review feedback on a proposal:**
1. `gh pr view <number> --repo <adr repo> --comments`. Also check inline review comments
   with `gh api repos/<owner>/<repo>/pulls/<number>/comments`.
2. Edit the ADR in its worktree to address each point. Add the options or consequences
   reviewers raised. Do not quietly drop concerns: record them under Consequences or
   More Information.
3. Run `adrctl -C <worktree> validate`, summarise the changes for the user, and with
   their OK run `adrctl -C <worktree> submit` to commit and push to the same PR.

**Accept or reject a proposal** (decision makers have agreed):
```
adrctl -C <worktree> status ADR-0042 accepted --decision-makers "alice,bob"
adrctl -C <worktree> validate --strict
adrctl -C <worktree> submit
```
`--strict` must pass for an accepted ADR: Confirmation rules present, no template
comments, decision makers named. A superseding proposal must be accepted before the
supersession can merge. Merging the PR is done by a person, or by an agent only if the
user explicitly asks and branch protection allows it (`gh pr merge`).

**Deprecate an accepted ADR** (no replacement):
`adrctl status ADR-0007 deprecated`. This creates an update worktree. Add a short
reason under "More Information" with the date, then validate and submit.

**Supersede an accepted ADR:** use the adr-author skill with `--supersedes`. If a newer
ADR already exists and only the link is missing:
`adrctl -C <worktree> status ADR-0007 superseded --superseded-by ADR-0042`. This updates
both files.

**Fix scope, tags or links of an accepted ADR** (for example, a review found that
`paths` misses code its rules govern): `adrctl worktree fix-0012-scope` opens an
`adr/update-...` worktree from the latest `main`. Edit only the metadata or links, then
validate and submit. Rewording the decision or its Confirmation rules is not a fix. It
needs a superseding ADR.

**Withdraw a proposal:** set it to `rejected` with a sentence on why, if the team
wants a record. If it was going to supersede other ADRs, `status ... rejected` restores
them to `accepted` in the same worktree. Otherwise close the PR (`gh pr close`) and delete
the branch.

**Number collision** (CI reports a duplicate number, usually after a race):
`adrctl -C <worktree> renumber 0042-your-title.md` moves your ADR to the next free
number and fixes references in it. Name the file, not just `ADR-0042`, because both
files carry that number. References to ADR-0042 in other ADRs stay as they are (they may
mean the other one), so check them. `submit` already does this automatically before a
branch is first pushed.

**Index:** `adrctl -C <ADR repo checkout> index` regenerates `<dir>/README.md`. CI
normally does this after merge, so do not include index changes in proposal PRs.

**Housekeeping:** `adrctl cleanup --dry-run`, then `adrctl cleanup`, removes worktrees
whose branches are merged into `main` (including squash merges). It keeps worktrees with
uncommitted changes or unpushed commits, never-pushed proposals, and branches deleted
without merging (an abandoned proposal: remove those by hand with
`git worktree remove` once the user confirms).

**Periodic review:** `adrctl validate` warns when an accepted ADR's `review-by` date has
passed. Offer to check whether the decision still holds. It might still hold, need
deprecation, or need superseding.
