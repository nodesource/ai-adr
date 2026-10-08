---
name: adr-review-proposal
description: Review a proposed Architecture Decision Record (an ADR pull request, branch or draft file) for quality, completeness, checkable confirmation rules, correct scope, and consistency with existing decisions. Use when the user asks to review, critique or check an ADR, an ADR PR or a decision proposal, or when the ADR repository's CI runs an agent review.
argument-hint: "[PR number | ADR id | file path]"
allowed-tools:
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" validate *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs validate *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" search *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs search *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" show *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs show *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" list *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs list *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" pending *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs pending *)'
  - 'Bash(git diff *)'
  - 'Bash(git log *)'
---

# Review an ADR proposal

Target: $ARGUMENTS

You are helping the team decide well. Judge whether the proposal is clear, honest and
enforceable, and whether it fits with existing decisions. Do not judge whether you
would have chosen the same option, unless the reasoning is unsound. Never approve or
accept the decision yourself. That is for the decision makers.

`adrctl` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs"` (Node 20+). If `${CLAUDE_PLUGIN_ROOT}` was not substituted, the
script is `../../scripts/adrctl.mjs` relative to this file. Format rules are in
`${CLAUDE_PLUGIN_ROOT}/reference/conventions.md`.

## 1. Get the proposal

- PR number: `gh pr view <n> --json title,body,files,headRefName,comments` and
  `gh pr diff <n>`. When you are inside a checkout of the ADR repository (for example,
  in CI), the changed files are on disk. Otherwise read them from the proposal's
  worktree, or with `git show origin/<branch>:<path>` in the adrctl cache (`adrctl
  where --json` gives `root`).
- ADR id or file path: read the file directly. `adrctl pending --json` maps ids to
  branches.

Note every ADR file the PR adds or changes. A supersession changes two files.

## 2. Mechanical checks

Run `adrctl validate --strict --json` in the ADR repository checkout or the proposal
worktree (use `-C <path>` after the subcommand if needed). Report errors that concern
the proposal's files. While the PR is still `proposed`, two failures are expected: the
"must be accepted before this supersession can merge" error, and strict-mode findings
that only apply once `accepted`. Mention them as "to fix before acceptance", not as
defects.

## 3. Substance checklist

Assess each item. Cite the section and quote the text when you flag something.

1. **Title** states the decision ("Use X for Y"), not just a topic.
2. **Context and Problem Statement**: is the problem clear to someone outside the
   team? Is it neutral, without presupposing the answer? Does it link evidence?
3. **Decision drivers** are explicit, and the outcome justification refers to them.
4. **Options**: at least two real alternatives. Status quo is included where relevant.
   Pros and cons are honest, and rejected options are not strawmen. Missing obvious
   alternatives are worth naming.
5. **Decision outcome** follows from the drivers and the pros and cons. Look for
   unsupported leaps.
6. **Consequences** include the costs, not only the benefits: migration effort,
   operational load, lock-in, skills.
7. **Confirmation rules** are concrete and verifiable from code, config or CI. For each
   vague rule, suggest a sharper rewrite. This matters most, because agents enforce
   ADRs through these rules.
8. **Scope**: `repos` and `paths` match where the decision applies. Too broad means
   noisy reviews, and too narrow means it is missed. `tags` reuse the existing
   vocabulary (`adrctl list --json` shows the tags in use).
9. **Consistency with existing decisions**: run `adrctl search <key concepts>` and
   `adrctl pending`. Flag contradictions with accepted ADRs that the proposal does not
   supersede. Flag overlap with other in-flight proposals, and missing `supersedes` or
   `related` links.
10. **Supersession bookkeeping**: if it supersedes ADRs, check that the Context explains
    what changed, and that those ADRs are marked `superseded-by` in the same PR.
11. **People**: decision makers are named. Consulted parties fit the blast radius, for
    example security for auth decisions and platform for infrastructure decisions.
12. **Readability**: concise, with no placeholder or template comments left in, and
    plain language.

## 4. Report

```markdown
## ADR proposal review: ADR-0042 Use Kafka for domain events

**Verdict:** Ready for decision | Needs changes before decision | Conflicts with existing ADRs

**Must address**
- Confirmation: "Use events appropriately" cannot be checked. Suggest: "Services publish
  domain events only via `lib/events.publish()`; no direct `kafka-python` imports outside
  `lib/events/`."
- Conflicts with ADR-0031 (accepted, "Publish domain events via the outbox") but does not
  supersede it. Either add `supersedes: [ADR-0031]` and explain why, or align with it.

**Should consider**
- Options omit managed alternatives (for example SNS/SQS). Add one, or say why it is out of scope.

**Mechanical**
- `adrctl validate --strict`: template comment left in "Pros and Cons".

**Looks good**
- Clear problem statement; drivers are explicit and used in the justification.
```

Keep it specific and actionable, and propose replacement text where you can. If it is
in good shape, say so briefly. Do not pad.

## 5. Deliver

- Default: print the review.
- Post to the PR only when asked, or when running in CI with instructions to post:
  `gh pr comment <n> --body-file <file>`, with `--repo <adr repo>` when you are not
  inside it. Use comment-only reviews. Never `--approve`.
- If the user is the author, offer to apply the suggested fixes in the proposal
  worktree (adr-lifecycle skill, "Address review feedback").
