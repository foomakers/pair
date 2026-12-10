# Decision: Conformance tests in packages/knowledge-hub/src/conformance/ are organized per target KB artifact, not per introducing story

## Date

2026-07-18

## Status

Superseded by [2026-12-02-skill-conformance-replaced-by-behavioral-evals](2026-12-02-skill-conformance-replaced-by-behavioral-evals.md)

## Category

Convention Adoption

## Decision

Conformance tests are organized per target KB artifact, not per introducing story; cross-cutting invariant files (e.g. `assess-output-only.test.ts`) are a deliberate exception. Decision-log ADLs are adoption-only: no dataset mirror (the dataset is a curated sample, not an auto-mirror of adoption). [way-of-working.md](../tech/way-of-working.md) Quality Gates points here.
