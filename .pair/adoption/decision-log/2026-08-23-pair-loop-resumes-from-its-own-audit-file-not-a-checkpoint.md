# Decision: `pair-loop`'s fan-out path resumes from its own audit file, not from `/pair-capability-checkpoint`

## Date

2026-08-23

## Status

Active

## Category

Convention Adoption

## Context

Story #250's AC10 states: "a killed run, re-invoked, resumes from the checkpoints written by
`/pair-capability-checkpoint` without re-running completed cards." `/pair-capability-checkpoint`
is a **per-story** artifact (`.pair/working/checkpoints/<story-id>.md`), written by the story's
own implement/publish-pr cycle — one story's progress, not a loop run's cross-card
selection/exclusion state.

The fan-out `pair-loop` workflow drives many stories per run, each of which may never reach
`/pair-process-implement` (a card can be excluded by eligibility, dependency, or mutex analysis
before any story-level checkpoint exists). "What has this run already decided about card X"
has no home in a per-story checkpoint, and the workflow already writes that state for the
audit trail (`## Audit Location`, AC4/AC10's transparency requirement).

## Decision

`pair-loop`'s fan-out path resumes by reading its own prior audit file at the start of a run and
excluding every card id previously recorded as `escalate`, a `failed-*` status, `autoAdvance:
true` (already merged), or `parked: true` (review-approved but awaiting human, per Auto-Advance
policy). The append-only, on-disk record AC10 already requires is reused as the resume source
instead of a second, loop-scoped checkpoint file.

`/pair-capability-checkpoint` is unaffected: `pair-implement-batch` and `/pair-process-implement`
still write and consume it per-story, once a card reaches that pipeline. The degraded, one-card
skill path resumes via `/pair-capability-checkpoint` for the single story it drives (AC10's
checklist wording) — the two paths resume differently.

## Alternatives Considered

- **A loop-level checkpoint file** (`.pair/working/checkpoints/loop-<run-id>.md`), written and
  read by `/pair-capability-checkpoint`: rejected — that skill's contract is story-scoped
  (branch, tasks done, decisions for ONE story); carrying cross-card loop state would violate it
  or require a second, incompatible schema inside the same skill.
- **No resume at all** (always restart at iteration 0): rejected — the regression AC10 exists to
  prevent: a killed run on a large eligible set would re-implement already-escalated or
  already-parked cards forever.

## Consequences

- The audit file is load-bearing for correctness, not only for the human-readable trail AC4
  requires — an audit write failure already HALTs the run (M5), also the right failure mode for
  resume-state loss.

## Adoption Impact

- None — a workflow-internal design decision, not an adoption-file schema change.
  `tech/automation.md`'s `## Audit Location` already documents the audit file this decision
  reuses.
