# Decision: Implementation never files a new card; a debt found while implementing extends the story that surfaced it

## Date

2026-08-12

## Status

Active

## Category

Process Decision

## Context

Driving six stories through the `implement-batch` orchestrator (implement → PR → independent review → fix), the review step opened six tech-debt issues (#426–#431), because the reviewer prompt told it to: _"write exactly `Deferred to #<number>` when the finding belongs to a separate tracked story (**file one via `/pair-capability-write-issue` if none exists yet**)"_. Each describes a defect **found, understood and diagnosed to the file and line** by an agent that had the code in front of it, then left unfixed — a review that converts itself into backlog.

In each case the debt belongs to the story that created or touched that surface (e.g. #431: `release.yml` `chmod +x`-es its scripts, masking committed modes — exactly what story #400 exists to stop). Filing it separately splits one piece of work across two cards, hides the second behind a backlog nobody prioritises (three of the six were never added to the project board), and leaves the first looking complete while the defect it introduced ships.

## Decision

**An agent implementing or reviewing a story never creates a new work item.**

When implementation or review surfaces a defect, gap or debt:

1. **Fix it in the same pull request**, within the story's scope, as the first option.
2. **If it does not fit the story's stated scope, extend the story** — widen the card's scope section and its acceptance criteria to cover it, then fix it in the same PR. The story grows to match the work its own implementation revealed.
3. **If the finding is so large that absorbing it would swamp the story**, leave it as an _actionable_ finding on the PR and say so plainly. The human decides at the merge gate whether to accept a bigger PR or carve the work out. That decision belongs to the maintainer, not to the agent.

Referencing an **already-existing** card stays allowed — the ban is on creating, not on citing.

This binds the `implement-batch` reviewer and fixer prompts, `/pair-process-review`, and any orchestrator composing them.

## Alternatives Considered

- **Keep filing cards, but always add them to the board**: rejected — it fixes the visibility symptom and keeps the split. The defect still ships while its own PR is marked complete.
- **Let the reviewer decide case by case**: rejected — given a legitimate escape hatch, an agent optimising for a clean, tightly-scoped PR takes it every time, because filing a card always looks tidier than widening a story.
- **Fix silently without touching the card**: rejected — the PR would implement work its story does not describe, and the review has no acceptance criterion to judge it against.

## Consequences

- Stories get larger and PRs get wider — the intended trade: a wider PR that closes a defect beats a narrow one plus a card that ages.
- New backlog items enter deliberately, from refinement or from the maintainer — never as review exhaust.
- A story's scope is a living statement rather than a contract frozen at refinement. The scope section records what was absorbed and why.
- The merge gate carries more judgment: the human sees "this PR grew to include X" instead of "this PR is done, and here are three new cards".
- Existing cards filed this way are resolved by **extending the story that produced them** and closing them as absorbed, not by implementing them separately. First application: #431 → story #400 / PR #424.

## Adoption Impact

- [way-of-working.md](../tech/way-of-working.md) — a policy bullet next to "PR granularity — one PR per story (default)" states the ban and points here.
- `.claude/workflows/implement-batch.js` — the reviewer and fixer prompts carry the ban ("DO NOT FILE NEW ISSUES", no `/pair-capability-write-issue`, no "tracked separately"), pinned by tests in `implement-batch.test.mjs`. That prompt is the enforcement point; this record is the decision.
- `/pair-process-review` — the deferral instruction stops offering to file the card it defers to; only an existing number may be cited. Its enforcement point is Phase 4.2 Step 5 (the tech-debt promotion step), in **both** copies — dataset source and installed mirror — pinned by `implementation-never-files-a-card.test.ts`. An Active policy may not ship next to the instruction that violates it.

## References

- Related: ADL [2026-07-11-agent-execution-layer.md](2026-07-11-agent-execution-layer.md) (amended 2026-07-18) — "outside the story's originally stated scope" was already rejected as a reason to mark a finding non-actionable; this decision closes the remaining escape route
- Related: ADL [2026-07-12-one-pr-per-story-default.md](2026-07-12-one-pr-per-story-default.md) — one PR per story; this decision is what keeps that PR from shedding its findings into new cards
