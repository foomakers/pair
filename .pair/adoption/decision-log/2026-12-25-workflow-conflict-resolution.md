# Decision: Review each automatic base conflict resolution

## Date

2026-12-25

## Status

Active

## Category

Process Decision

## Context

When parallel pull requests change the same lines, the first merge can block the others. [#924](https://github.com/foomakers/pair/issues/924) lets maintainers delegate that conflict without accepting an unreviewed merge.

## Decision

Each workflow can opt in to a separate resolution step. By default, `align` still aborts a conflicting merge and the run stops. Only a conflict can enter resolution. The agent merges the observed base into the observed PR head and edits only the reported paths. A script verifies the merge and both refs before publishing with a lease. A moved ref, leftover markers or unrelated edits prevent publication and require restoration.

If any conflict involves a lockfile or generated mirror, park the card without pushing. Limit resolution attempts per run to two by default. A workflow can change the limit. On exhaustion, park and name the paths on the card.

Record the resolved paths and return the new head to review. Repeat gates and obtain fresh approval as required by the workflow. Earlier verdicts and approvals apply only to the previous head.

## Alternatives Considered

- Resolving inside `align` would change every existing workflow.
- Rebasing would rewrite the history used to [verify the branch](2026-11-14-process-faults-never-spend-card-budgets.md).

## Consequences

Reviewers can inspect the merge and catch lost intent. Each resolution costs a review round. A maintainer handles generated files and persistent conflicts.

## Adoption Impact

[Way of working](../tech/way-of-working.md) records the opt-in and limits. The workflow keeps checks and approval explicit under [ADR-036](../tech/adr/adr-036-no-hidden-rules-approvals-and-gates-are-steps.md).
