# Decision: The breakdown-to-task feedback loop is one mechanism owned by /pair-process-implement, batched per invocation

## Date

2026-08-28

## Status

Active

## Category

Process Decision

## Context

Story #220: progress visibility at task granularity during autonomous runs — as the AI advances through a story's inline task breakdown, the checklist item is ticked and a progress comment posted (R4.6, spec G10). Forces:

- **Where it lives.** The story names three surfaces — `/pair-process-implement` (#256, the insertion point), the supervisor loop (#219/#250), `/pair-capability-write-issue` (the PM write patterns) — and requires the manual and the supervised path to behave *identically* ("one mechanism").
- **How often it speaks.** A comment per task is the feed D22's reading budget exists to prevent; a comment only at the end says nothing while the run is in flight.
- **How the tick is written.** `/pair-capability-write-issue`'s write mode is a **full-body overwrite**; there is no partial-body write in the corpus. Ticking through it means the caller passes the current body with one line patched — the read-merge contract `/pair-process-plan-tasks` is already held to.

## Decision

**One mechanism, owned by `/pair-process-implement`, specified once in the KB, flushed once per invocation.**

1. **The mechanism is a guideline**, `knowledge/guidelines/collaboration/project-management-tool/task-progress-feedback.md`: the task-ID locator, the tick-only diff-checked patch, the batch format, the outcome vocabulary and the fallbacks. The skills point at it and never restate it (D18 — one owner per rule).
2. **`/pair-process-implement` is the only caller.** A supervised run reaches the same code path through `/pair-loop` → `/implement-batch` → `/pair-process-implement`, so the two paths are identical *by construction*. `/pair-loop` carries an explicit boundary forbidding a second per-task writer.
3. **The batch unit is one `/pair-process-implement` invocation over one story** — a manual session is one iteration; a supervised run contributes one per card per pass. The queue is flushed exactly once, at Step 3.1b, including on the way out of a HALT. An empty queue posts nothing.
4. **The transport is `/pair-capability-write-issue`**, declared an **Optional** composed skill: write mode for the tick (caller-patched full body, diff-checked before the call, **`$on-failure: report`**), `$mode: comment` for the batch. A missing writer degrades the feedback and never blocks the story; `$on-failure: report` makes a *present but failing* writer degrade the same way instead of HALTing the run.

## Alternatives Considered

- **Implement it in the supervisor loop (#219/#250)**: Rejected. It covers the supervised path only — a human-invoked `/pair-process-implement` stays silent — and puts a merit-free orchestrator (D18) in the business of reading task outcomes. Two implementations would drift.
- **A dedicated `/report-progress` capability skill**: Rejected. A skill adds an invocation surface, a version and a degradation contract for logic with exactly one caller. If a second caller appears, the guideline is already the shared owner.
- **One comment per task**: Rejected on D22 — the batched form carries the same lines in one read.
- **One comment per story, at merge**: Rejected. It says nothing while an unattended run is in flight.
- **A new tick-only mode on `/pair-capability-write-issue`**: Rejected for now. It duplicates the read-merge contract and makes `/pair-capability-write-issue` aware of the checklist grammar — a second owner of the locator rule. The caller-side diff check gives the same safety with no new mode; what the tick needs from the transport is a **failure policy** (`$on-failure: report`), not a mode.
- **Persisting the progress queue across invocations** (written beside the checkpoint at Step 2.8, flushed by the resumed invocation): Rejected for now. It re-opens the accretion the invocation scoping closes — a catch-up comment for work a human may already have acted on — and obliges every resumed invocation to reconcile a queue against work it may have redone. The window it would cover is bounded by one invocation and loses no state, only narrative.

## Consequences

- `/pair-process-implement` gains one optional composition and one closing step; its 5-step task cycle is unchanged.
- The tick's safety rests on a caller-side diff check (exactly one checkbox-only line changed, or the write is abandoned), because the transport cannot enforce it. Stated in the guideline and in `/pair-capability-write-issue`'s composition interface, and asserted in conformance tests.
- Feedback failures are never blocking: a locator mismatch, a body edit race or a tracker error degrades to *comment-only* and the run continues. A story can therefore be complete with an unticked item — the comment names the ID so a human can tick it.
- **The transport must not HALT for the tick.** A HALT in a composed skill propagates to its caller, so the tick passes **`$on-failure: report`** (`/pair-capability-write-issue` Step 8b): its write-mode HALTs — unresolvable id, unconfirmed board membership, tracker error — become the returned outcomes `not-found`, `membership-unconfirmed`, `write-failed` (mechanics in the guideline). The exemption is deliberately narrow — an unsupported `$type`, a missing template and a malformed `state-mapping` still HALT for every caller, being deterministic caller/configuration bugs.
- **A batch lost with its session is not recovered.** The queue is invocation-scoped and lives in session memory, while the checkpoint is persisted after every task: an invocation that dies before the flush leaves its lines — including any `write-failed`/`not-found` diagnostic — unposted on any invocation. **The ticks stand; the lines do not.** Accepted: see Alternatives Considered.
- Cadence and verbosity are defaults, not law: a project that wants different ones declares them in its own adoption.

## Adoption Impact

- [way-of-working.md](../tech/way-of-working.md): no change required — no new gate, board state or PM tool obligation; the existing Assignment and PM-tool sections already cover the writes.
- No dataset mirror for this ADL: sibling entries in `adoption/decision-log/` are adoption-only records, per the convention recorded in [2026-07-18-conformance-test-per-file-not-per-story.md](./2026-07-18-conformance-test-per-file-not-per-story.md).
- The *mechanism* is KB content and therefore ships: `packages/knowledge-hub/dataset/.pair/knowledge/guidelines/collaboration/project-management-tool/task-progress-feedback.md` plus its generated `.pair/knowledge/**` mirror.
