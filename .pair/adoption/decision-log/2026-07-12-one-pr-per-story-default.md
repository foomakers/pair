# Decision: One PR per story is the default

## Date

2026-07-12

## Status

Active

## Category

Process Decision

## Context

Story #199 landed its inline tasks T1-T10 in one PR (#311), flagged in review
as a deviation from the story's "suggested batching" wording (smaller PRs per
task). The user confirmed generally (not just for #199) that one PR per story
should be the default, not an exception to justify.

## Decision

A story's work lands in a single PR by default, even when the story is
broken into multiple inline tasks/findings. Splitting a story's work across
multiple PRs requires an explicit reason (e.g. the story is unusually large,
or parts of it are independently shippable/needed sooner) — it is not the
default.

The adopted convention is recorded in
`.pair/adoption/tech/way-of-working.md` (Delivery / PR granularity section);
this ADL is the historical record of why.

## Alternatives Considered

- **Task-per-PR granularity**: rejected — more review overhead (context re-established
  per PR), merge-order coordination, no benefit when tasks are tightly related.
- **Case-by-case judgment call with no default**: rejected — implementers guess whether batching will be flagged;
  a default removes the ambiguity and still allows exceptions.

## Consequences

- Reviewers see the full story diff: larger surface, full context in one pass.
- Large stories may need a bigger review budget per PR; accepted tradeoff.
- Story/task templates that read as "suggested batching" per task should be
  read as suggested internal commit structure (commit per task, per existing
  Commit History Policy in way-of-working.md), not as a mandate for separate
  PRs.

## Adoption Impact

- `.pair/adoption/tech/way-of-working.md`: added a PR granularity statement
  under the delivery/commit-history guidance making single-PR-per-story the
  default.
