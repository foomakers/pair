# Decision: Verify documentation changes through story acceptance criteria

## Date

2026-12-15

## Status

Active

## Category

Process Decision

## Context

A generic documentation checkbox does not tell a reviewer which instructions to follow or what result to expect. [#850](https://github.com/foomakers/pair/issues/850) illustrates the gap for workflow creation and editing.

## Decision

During refinement, identify which documented behavior or instructions change. Write a verifiable acceptance criterion for each affected user journey. Name the relevant documentation, the action to check and the observable result. If no documentation is affected, record the reason.

## Alternatives Considered

- **A single checkbox** leaves the expected outcome unspecified.
- **A separate documentation story** can leave instructions stale between merges.

## Consequences

Keep the criteria aligned with scope changes. Update affected documentation in the same PR and provide evidence for each criterion before marking the story Done. A broader catalog or tutorial may still have its own story.

## Adoption Impact

[Way of working](../tech/way-of-working.md#documentation-in-the-definition-of-done) applies this rule to Pair stories.
