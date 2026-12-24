# Decision: record card eligibility between steps, stop nothing

## Date

2026-12-24

## Status

Active

## Category

Process Decision

## Context

Story #917: a card can be closed or reassigned while its unattended run goes on. The maintainer decided the rule on the card.

## Decision

- At each step boundary the host reads the card once and records `eligible`, `ineligible` or `unknown`. Enforcement is a later card.
- `ineligible` only for a card closed, reassigned or left unassigned after the start. A failed read is `unknown`.
- The comparison uses the facts from the start of the run, updated by the run's own assignment and merge. A step that assigns the card costs one more read, because adapters do not return the assignee they wrote.
- An added assignee is not a reassignment. A run without start facts records `unknown` and never adopts a closed card as its reference.
- `PAIR_RUN_ELIGIBILITY=off` is the rollback switch of the story.

## Alternatives Considered

- **Expect the login from the step's `assign`**: `me` and `@me` are resolved by the adapter, so the engine cannot know them.
- **Read after every step result**: checks mid-run writes of steps still in flight and doubles the reads.

## Consequences

One more tracker read per boundary. `state.json` gains an optional `eligibility` field. #936 shows it in the Fleet run view.

## Adoption Impact

None.
