# Decision: Risk classification is the classify-risk library workflow

## Date

2026-12-16

## Status

Active

## Category

Process Decision

## Context

Story #843. Revisits [2026-11-28 Workflow classification](2026-11-28-workflow-classification.md): classifying inside `refine-story` and `review` hides the risk decision, duplicates it per kind and cannot be overridden by a project.

## Decision

Supersedes [2026-11-28 Workflow classification](2026-11-28-workflow-classification.md). `refine-story` and `review` no longer classify and `with.classify` fails validation naming step, key and fix. The shipped `classify-risk` library workflow is included with `uses: classify-risk`: `assess` (a `classify` step, skill `pair-capability-classify`) then `publish` (a `labels` step replacing the `risk:` prefix). `mode: initial` (default) publishes the assessed tier; `mode: reassess` classifies the PR diff and `assess` outputs the higher of the existing and assessed tier, so a lower or equal tier changes no label. Only `labels` writes labels. A project file `.pair/adoption/tech/workflows/classify-risk.yaml` replaces the shipped one. Refinement includes it as `initial`; the review-bearing workflows include it as `reassess`. A `labels` step replacing `risk` is the producer a `risk:` `when` condition looks for. Tiers and the quality model are unchanged.

## Alternatives Considered

- Keep embedded classification with a flag: leaves the decision invisible and not overridable.
- A separate preset registry: the library directory already is the single shipped include.

## Consequences

A bare `review` or `refine-story` step no longer labels risk: add the include (migration note in the workflow grammar). Classification runs once per include, not once per reviewed head.

## Adoption Impact

`adoption/tech/way-of-working.md` records the convention.
