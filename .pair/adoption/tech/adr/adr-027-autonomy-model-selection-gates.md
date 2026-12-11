# ADR-027: Autonomy model — selection, target and two gates, resolved by one function

## Status

Superseded by [ADR-036](adr-036-no-hidden-rules-approvals-and-gates-are-steps.md).

## Date

2026-09-30

## Decision

One autonomy function resolves selection, target and two gates (`prepare`, `merge`); eligibility is an any-of `filter` (revises ADR-013 Q2b), `pair-next` gains `--assignee` and `--status` and `--filter` is any-of (amends ADR-017 §1), supersedes decision-log `2026-08-20-eligibility-is-one-literal-label-until-the-filter-widens`.
