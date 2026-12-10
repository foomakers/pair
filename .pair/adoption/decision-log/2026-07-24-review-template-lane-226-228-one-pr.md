# Decision: AC3 of #226 delivered in the #228 PR (shared review-template lane)

## Date

2026-07-24

## Status

Active

## Category

Process Decision

## Context

Story #228 (verdict-first code-review template) and #226 (AC3: review-side cost section + classify-on-review floor) mutate the same exclusive lane: the code-review template plus `/pair-process-review` output and classification behaviour. Two PRs would put two changes on the same files, forcing merge-order coordination and a rebase conflict on `code-review-template.md` and the review SKILL. A scope directive folded #226 AC3 into the #228 PR (#376). Per the one-PR-per-story default (`2026-07-12-one-pr-per-story-default.md`) crossing a story boundary needs an explicit reason; recorded here.

## Decision

Deliver AC3 of #226 (review-side cost section + classify-on-review raise-only
floor) inside the #228 PR (#376). The stories share one exclusive review-template
lane; co-delivery avoids a merge conflict on identical files. #226's remaining
ACs stay tracked on #226.

## Alternatives Considered

- **One PR per story (the default)**: rejected here — same files; parallel PRs conflict and need
  serialized merges, no isolation benefit.
- **Defer #226 AC3 to a follow-up PR after #228 merges**: rejected — cost section half-specified between merges,
  duplicated review-skill edit surface.

## Consequences

- PR #376 closes #228 and satisfies #226 AC3; the #226 issue is updated to
  reference #376 for that AC.
- Reviewers see both changes in one diff: larger surface, one coherent review.
- Explicit exception to the one-PR-per-story default, scoped to the shared-lane rationale; the default is not loosened.
