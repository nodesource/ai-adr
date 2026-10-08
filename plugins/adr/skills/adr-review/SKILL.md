---
name: adr-review
description: Review code changes for compliance with the team's accepted Architecture Decision Records (ADRs). Produces cited findings, such as violations of ADR confirmation rules, reliance on superseded decisions, and significant decisions that need a new ADR. Use as part of any code or pull request review, when the user asks to check a diff, branch or PR against ADRs or architecture decisions, or before opening a PR with architecturally significant changes.
argument-hint: "[base ref | PR number]"
allowed-tools:
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" relevant *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs relevant *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" search *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs search *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" show *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs show *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" list *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs list *)'
  - 'Bash(git diff *)'
  - 'Bash(git log *)'
  - 'Bash(git merge-base *)'
---

# Review a change against ADRs

Target: $ARGUMENTS

This review answers one question: does this change respect the team's accepted
architecture decisions, and does it make a new one that should be recorded? It does not
cover general code quality. Other reviewers handle that, and this report can be merged
into theirs as an "ADR compliance" section.

`adrctl` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs"` (Node 20+). Put options after the subcommand. If
`${CLAUDE_PLUGIN_ROOT}` was not substituted, the script is `../../scripts/adrctl.mjs`
relative to this file.

## 1. Identify the change

- PR number: `gh pr view <n> --json baseRefName,headRefName,files` and
  `gh pr diff <n>`. If the PR is checked out locally, use `git diff origin/<base>...HEAD`.
- Base ref given (for example `origin/main`): `git diff <base>...HEAD`, plus uncommitted
  changes with `git diff HEAD`.
- Nothing given: the current branch against its upstream default branch. Use
  `--diff` with no value, which picks `origin/HEAD`.

Skim the diff to understand what it does before checking rules.

## 2. Find the governing ADRs

- `adrctl relevant --diff <base> --json`, or pass the PR's file list explicitly:
  `adrctl relevant <files...> --json`.
- `adrctl search <concepts> --json` for the significant concepts the diff touches:
  new dependencies (look at manifests such as `package.json`, `pyproject.toml`,
  `go.mod` and `pom.xml`), new infrastructure, new endpoints or protocols, auth, data
  access, messaging, caching and configuration. Scoping misses ADRs whose globs do not
  name these files.
- Keep `accepted` ADRs as rules. Note relevant `proposed` ones separately. They are
  context, not rules.

If no ADR repository is configured, say so in one line and stop. Do not invent
decisions.

## 3. Check each rule

For every governing ADR, run `adrctl show <ID>` and read `Decision Outcome` and
`### Confirmation`. For each Confirmation rule that the diff could affect:

- Look at the changed lines and enough surrounding code to judge, including callers,
  imports and config.
- Decide: **complies**, **violates**, or **cannot tell**. "Cannot tell" means the rule
  is ambiguous or the evidence is outside the diff.
- Only report what you can point to. Each finding needs an ADR id, the rule (quoted or
  paraphrased), and a `file:line` in the change.

Also look for:

- **Undocumented decisions**: the change introduces something architecturally
  significant that no ADR covers, such as a new data store, framework, external
  service, protocol, cross-service dependency, or a change to the auth or deployment
  model. Not every new library qualifies. Use the adr-author skill's bar.
- **Stale references**: code, comments or docs citing an ADR that is now `superseded`
  or `deprecated`.
- **Implemented proposals**: code implementing a `proposed` ADR before it is accepted.
  Flag this as informational.

## 4. Report

Use this format, most severe first. Omit empty sections.

```markdown
## ADR compliance

Checked against: ADR-0012, ADR-0031 (accepted); ADR-0044 (proposed, informational)

### Violations
- **ADR-0012** *Use PostgreSQL for transactional data*, rule "no raw SQL outside
  `src/db/repositories`": `src/api/orders.py:88` builds a SQL string in the handler.
  Fix: move it into `OrderRepository`. If raw SQL is truly needed here, that is a
  change to ADR-0012 and needs a superseding ADR.

### Needs clarification
- **ADR-0031** outbox rule: `src/billing/charge.py:40` publishes after commit without
  the outbox. The rule does not say whether billing is in scope.

### Undocumented decisions
- Introduces Redis as a cache (`docker-compose.yml:23`, `src/cache.py`). No ADR covers
  caching. Consider proposing one (adr-author).

### Notes
- Implements proposed ADR-0044, which is still under review.
```

If there are no findings: `ADR compliance: no issues. Checked ADR-0012, ADR-0031.`

Severity:
- **Violation**: clearly contradicts an accepted ADR's decision or Confirmation rule.
  This should block merge, unless a superseding ADR or an explicit exception is agreed.
- **Needs clarification**: plausible conflict, or the ADR is ambiguous. Ask the
  author, and suggest tightening the ADR if the rule itself is unclear.
- **Undocumented decision**: not a defect in the code. A prompt to record the decision.
- Never report a `proposed`, `rejected` or `deprecated` ADR as a violation.

## 5. Deliver

- Default: print the report.
- Posting to the PR (only when asked, or when running in CI with instructions to post):
  `gh pr comment <n> --body-file <file>`, or one line per finding with
  `gh pr review <n> --comment --body-file <file>`. Never approve or request changes on
  the user's behalf unless asked.
- When this runs inside a broader review, return just the "ADR compliance" section so
  it can be merged into the overall report.
- Offer follow-ups: fix the violations, or draft an ADR for an undocumented decision.
