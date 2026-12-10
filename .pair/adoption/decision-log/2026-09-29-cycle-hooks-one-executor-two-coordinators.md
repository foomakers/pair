# Decision: cycle hooks run through one shared script the two portable coordinators call; the batch engine reports its own skip once per run

## Date

2026-09-29

## Status

Superseded by [ADR-036](../tech/adr/adr-036-no-hidden-rules-approvals-and-gates-are-steps.md).

## Category

Tooling Preference

## Decision

Cycle hooks run through one shared executor script called by both portable coordinators; contract now in ADR-036.
