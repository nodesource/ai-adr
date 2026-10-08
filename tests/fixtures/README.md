# Test fixtures

- `json-adr-v1.schema.json`: the JSON-ADR v1 schema, copied unmodified from
  [joshrotenberg/adrs](https://github.com/joshrotenberg/adrs) at
  `schema/json-adr/v1.json`, commit `4ff891b34d7b291bc83aed56250a1b2bca3754c9`
  (2026-01-26). adrs is dual-licensed MIT or Apache-2.0. The tests validate
  `adrctl export` output against it, so a schema change upstream means
  re-copying this file and re-running the tests.
