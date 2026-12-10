# Decision: what blocks the delivery cycle comes from adoption, not a workflow rule

## Date

2026-09-24

## Status

Superseded by [ADR-032](../tech/adr/adr-032-step-kinds-contracts-and-result-collection.md).

## Category

Tooling Preference

## Decision

Blocking severity floor and dispatch ceiling are read from `.pair/adoption/`, not hard-coded in `cycle-state.mjs`; contract now in ADR-032.
