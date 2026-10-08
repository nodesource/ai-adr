---
name: adr-consult
description: Find and apply the team's Architecture Decision Records (ADRs) before designing or changing code. Use when planning or implementing a change that touches architecture, such as new dependencies or frameworks, data stores, APIs and protocols, service boundaries, messaging, auth and security, infrastructure, deployment, observability or cross-cutting patterns. Also use when the user asks "is there an ADR for X", "what did we decide about X" or "why do we do X", and before proposing a new ADR.
argument-hint: "[topic or files]"
allowed-tools:
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" relevant *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs relevant *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" search *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs search *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" show *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs show *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" list *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs list *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" pending *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs pending *)'
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs" where *)'
  - 'Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs where *)'
---

# Consult team ADRs

Topic: $ARGUMENTS

Accepted ADRs are binding team decisions. Your job is to find the ones that matter for
the work at hand, follow them, and surface conflicts early. Do this before the plan is
settled, not after the code is written.

`adrctl` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/adrctl.mjs"` (Node 20+). Put options after the subcommand, for example
`adrctl relevant --json`. If `${CLAUDE_PLUGIN_ROOT}` was not substituted, the script is
`../../scripts/adrctl.mjs` relative to this file.

## Steps

1. **Scope.** Work out which files and concepts the task touches: files you will edit or
   create, plus concepts such as "message queue", "authentication", "caching" or a
   library name.

2. **Find candidates.** Run these together:
   - `adrctl relevant <file> <file> ... --json` for the files you expect to touch. Use
     `adrctl relevant --diff --json` if changes already exist. Use
     `adrctl relevant --json` with no files for "what applies to this repo".
   - `adrctl search <concept words> --json` for each important concept. Scoping only
     catches ADRs whose globs match, and search catches the rest.
   - `adrctl pending --json` if you may end up proposing something. Someone may already
     be proposing it.

   If adrctl says no ADR repository is configured, tell the user once, suggest the
   adr-setup skill, and continue the task without ADRs. Do not block on it.

3. **Read what matters.** `adrctl show <ID> ...` for every `path`- or `repo`-tier result
   and for search hits that are plausibly on topic. For `global`-tier ADRs, read the
   title, and open the ADR only when its subject relates to the task. Focus on
   `Decision Outcome` and `### Confirmation`. Those are the rules.

4. **Apply.**
   - `accepted`: treat as a constraint on your plan and code. Follow its Confirmation
     rules.
   - `superseded`: follow the ADR in `superseded-by` instead, and read that one.
   - `deprecated` or `rejected`: not binding. A rejected ADR tells you an idea was
     already declined, so mention it if the plan revives that idea.
   - `proposed` (including `pending` branches): advisory only. Mention it when it
     overlaps, because the team may be about to decide differently.

5. **Report briefly** before continuing, for example:

   > Governing decisions: ADR-0012 *Use PostgreSQL for transactional data* (persist
   > through `src/db/repositories`, no raw SQL in handlers); ADR-0031 *Publish domain
   > events via the outbox*. No conflicts with the plan.

   If nothing applies, say so in one line and carry on.

## When the task conflicts with an accepted ADR

Stop before implementing the conflicting part. Tell the user which ADR, which rule,
and why the task collides with it. Offer the options:

1. Change the approach to comply. This is usually the right answer.
2. Propose a new ADR that supersedes or amends it (adr-author skill), then proceed once
   it is accepted.
3. Proceed as a documented exception, only if the user explicitly says so. Record the
   exception and reason in the PR description.

Never silently deviate, and never edit an accepted ADR to make it fit the code.

## Notes

- Run the lookup once per task, and again only if the scope changes materially.
- When the user only asks a question ("what did we decide about caching?"), answer from
  the ADRs with ids and links (the `path` field), and quote the decision outcome.
- If you notice the task makes a significant decision no ADR covers, mention that an
  ADR may be worth writing (adr-author skill) after the work is done.
