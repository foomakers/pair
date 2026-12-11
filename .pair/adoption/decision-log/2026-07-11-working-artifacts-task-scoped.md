# Decision: `.pair/working/` Artifacts Are Task-Scoped and Cleaned Up

## Date

2026-07-11

## Status

Active

## Category

Process Decision

## Context

Story #254 (`pair-capability-checkpoint`) writes checkpoints to `.pair/working/checkpoints/<story-id>.md`. Concern (PR #270): checkpoint content must not **leak as context** into unrelated chats/activities, and finished-story checkpoints should not linger. D14 governs distribution (`.pair/working/` never touched by `install`/`update`); a **runtime consumption-scope** policy was missing.

## Decision

**A `.pair/working/` artifact is task-scoped, consumed only downstream, and cleaned up on completion.**

- **Scope:** a checkpoint (or report/handoff) belongs to exactly one task/story, consumed only when resuming _that_ task (next session or subagent on the same work). NEVER loaded as ambient context into a chat or activity unrelated to that task.
- **Writing is unconstrained:** may be written automatically (e.g. between tasks); the constraint is consumption scope.
- **Cleanup:** when the story is Done (its closing phase, or PR merge), the checkpoint is removed.

`AGENTS.md` (dataset-shipped + root `AGENTS.md`/`CLAUDE.md`) carries only the principle: `.pair/working/` is never loaded as context unless explicitly specified; the skills using it decide if and how. Scope/consumption/cleanup detail lives in `checkpoint` `SKILL.md` Core Rule "Task-Scoped, Cleaned Up" (dataset + installed mirror).

## Alternatives Considered

- **Make checkpoint writes opt-in / never automatic**: rejected — auto-write is a useful default; the risk is leakage, not the write.
- **Rely on D14 only**: rejected — D14 covers distribution, not runtime consumption scope.
- **No cleanup (leave checkpoints in place)**: acceptable but weaker — stale checkpoints add noise and risk out-of-context pickup; cleanup preferred.

## Consequences

- Composers that consume checkpoints (`/pair-process-implement` closing phase #256, `/pair-capability-publish-pr` #255, future supervisor #212) must scope reads to the active task and remove the checkpoint on story completion.
- Cleanup is enforced at merge now: `/pair-process-review` Phase 6.5 (Branch Cleanup) removes `.pair/working/checkpoints/<story-id>.md` when the story's PR merges (dataset + installed mirror). The `/pair-process-implement` closing phase (#256) remains responsible for cleanup when a story completes without going through review-merge.

## Adoption Impact

- No project-level configuration change. Cross-cutting skill rule in `AGENTS.md` (dataset-shipped + root, inherited downstream) and `checkpoint` `SKILL.md` (dataset + installed mirror).
