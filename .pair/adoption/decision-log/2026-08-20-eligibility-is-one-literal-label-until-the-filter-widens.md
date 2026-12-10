# Decision: automation eligibility is ONE literal label — no boolean grammar until `pair-next --filter` widens first

## Date

2026-08-20

## Status

Superseded by [ADR-027](../tech/adr/adr-027-autonomy-model-selection-gates.md)

## Category

Convention Adoption

## Decision

`## Eligibility` is **exactly one literal label**, matched by string equality (the `pair-next --filter` query, ADR-017 §1). A comma, a second non-empty line, a standalone `AND` / `OR` / `NOT` token or a second colon-carrying token is a broken adoption file and HALTs the consumer, never partially honoured; a legitimate label the checks reject is renamed or re-projected (`tech/risk-matrix.md` Tag Projection). ADR-027 (2026-09-30) widened `--filter` to any-of; `## Eligibility` itself keeps its one-literal-label rule.
