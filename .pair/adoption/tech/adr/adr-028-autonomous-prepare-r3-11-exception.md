# ADR-028: Autonomous prepare is a maintainer-chosen exception to R3.11

## Status

Superseded by [ADR-036](adr-036-no-hidden-rules-approvals-and-gates-are-steps.md).

## Date

2026-09-30

## Decision

Phase 0 of `/pair-process-refine-story` (R3.11) is lifted only when both `$approval: auto` and `$prepare: never|when` are passed; `$approval: auto` alone still halts. Self-answers go to the story's `## Assumptions`; ADR-024 §8 (tag dispatch refuses refine-story) is unchanged.
