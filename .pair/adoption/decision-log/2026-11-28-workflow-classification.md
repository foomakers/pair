# Decision: Workflow classification

## Date

2026-11-28

## Status

Superseded by [2026-12-16 Risk classification is the classify-risk library workflow](2026-12-16-workflow-classify-risk-library.md)

## Category

Process Decision

## Context

Story #713 makes classification an explicit workflow step while preserving existing workflows and their risk labels.

## Decision

`refine-story` and `review` classify by default; `with: { classify: false }` disables their embedded classification. A `classify` step can place classification explicitly. A risk-label condition without an earlier potential classifier warns without blocking execution, since an existing label can still match. Review classification confirms or raises the existing tier and never lowers it. The existing quality model and tiers remain unchanged.

## Alternatives Considered

- Default classification off: would silently change existing workflows.
- Reject conditions without an earlier classifier: would block valid runs using existing labels.
- Allow review to lower risk: would weaken the established review tier.

## Consequences

Existing workflows retain classification; workflows with an explicit step can disable embedded classification to avoid duplication. Warnings identify potentially missing producers without preventing execution.

## Adoption Impact

`adoption/tech/way-of-working.md` records the current workflow classification convention.
