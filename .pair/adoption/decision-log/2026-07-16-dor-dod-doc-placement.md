# Decision: DoR/DoD doc placement — `collaboration/project-management-tool/`, not `quality-assurance/`

## Date

2026-07-16

## Status

Active

## Category

Convention Adoption

## Context

Story #241 added the canonical DoR/DoD guideline (R3.8/R3.9) at `.pair/knowledge/guidelines/collaboration/project-management-tool/definition-of-ready-and-done.md` (root + dataset mirror), next to `canonical-states.md` (directory from #240, see [adr-011-canonical-states-state-mapping.md](../tech/adr/adr-011-canonical-states-state-mapping.md)). Epic #202's addendum calls it "the companion DoR/DoD guideline" but does not pin the directory, so choosing `project-management-tool/` over `quality-assurance/` (the obvious home by name) was a fresh structural decision, inferred from the sibling doc. PR #340 review: record it as a light ADL.

## Decision

Canonical process/workflow-state definitions decided at the epic #202 level — `canonical-states.md`, `definition-of-ready-and-done.md`, and any future doc in that family — live together in `.pair/knowledge/guidelines/collaboration/project-management-tool/`, not `.pair/knowledge/guidelines/collaboration/quality-assurance/`.

Rationale: primary consumers are PM-tool-facing capabilities (`/pair-capability-verify-done`, `/pair-process-refine-story`, `/pair-next` state resolution), same as `canonical-states.md`. DoD's per-tier hooks reference QA concerns but the doc is a state-readiness gate, not QA process guidance; one directory stays the single place for "what does Ready/Done mean".

## Alternatives Considered

- **`quality-assurance/`**: Rejected: core content is consumed by the same PM-tool-facing capabilities as `canonical-states.md`; splitting hides the "companion guideline" relationship.
- **A new shared directory (e.g. `state-definitions/`)**: Rejected: churn; `project-management-tool/` already holds the sibling doc.

## Consequences

- Future canonical process-state docs (epic #202 level, or companions to `canonical-states.md`) default to `collaboration/project-management-tool/`.
- Primarily QA-process guidance (manual test suite, code-review checklist mechanics) still belongs in `quality-assurance/`.
- No file moves: `definition-of-ready-and-done.md` (root + dataset) and its docs-site mdx already live there.

## Adoption Impact

- No adoption file changes: KB content-organization convention, not an `adoption/tech/*.md` or `adoption/product/*.md` fact.
