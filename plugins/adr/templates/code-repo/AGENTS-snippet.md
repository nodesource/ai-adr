## Architecture decisions

This repository follows the team's Architecture Decision Records (ADRs), stored in
the shared ADR repository configured in `.adr.json`.

- Before planning or making an architecturally significant change (new dependency,
  data store, protocol, service boundary, cross-cutting pattern, security or
  deployment model), find the ADRs that govern it and follow them:
  `adrctl relevant <files>` and `adrctl search <keywords>`.
- If a change would contradict an accepted ADR, stop and say so. Do not silently
  deviate. Either change the approach or propose a new ADR that supersedes it.
- When the team makes a new significant decision, propose an ADR instead of only
  describing it in a PR description or chat: `adrctl new "<title>"` prints a worktree
  path. Fill in the file there, then run `adrctl -C <worktree> submit`.
- Code reviews include an ADR compliance check against the `### Confirmation`
  rules of the governing ADRs.

With the `adr` Claude Code plugin installed, the `adr-consult`, `adr-author`, `adr-import`, `adr-reconcile`,
`adr-lifecycle`, `adr-review` and `adr-review-proposal` skills do this for you.
Without it, run `node <path-to>/adrctl.mjs --help` (Node 20+).
