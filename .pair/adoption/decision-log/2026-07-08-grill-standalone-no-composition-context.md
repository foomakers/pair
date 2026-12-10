# Decision: `pair-capability-grill` Runs Standalone Without Composition Context

## Date

2026-07-08

## Status

Active

## Category

Process Decision

## Context

Story #229: does `pair-capability-grill` require a composing caller (`/pair-process-brainstorm`, `/pair-process-refine-story`), or run standalone when a human invokes it ("grill me on X")? Open question **Q8**, cited as "decision Q8" in `SKILL.md` (Composition Interface § standalone); this record is its durable home (sibling of [2026-07-08-husky-default-hook-manager.md](2026-07-08-husky-default-hook-manager.md), same gap for D21/Q11).

## Decision

**`pair-capability-grill` runs standalone with no composition context required.** When invoked directly (not composed by another skill), `$mode` defaults to `interview`; if `$topic` is also omitted, the opening question of the interview simply asks for it. `sync` mode is the one exception — it always requires a target story (`$story`), whether composed or standalone, since sync has no meaning without a story to align on.

Standalone sessions remain write-free like composed ones: the synthesis is printed in conversation rather than returned to a caller, and a `.pair/working/` handoff file is offered (not auto-written) on interruption or explicit request.

## Alternatives Considered

- **Require a composing caller always**: rejected — unusable for an ad-hoc human interview, the skill's most direct use case (named in the story's Business Rules).
- **Standalone mode auto-writes a handoff file**: rejected — contradicts the write-free contract; handoff stays opt-in.

## Consequences

- `pair-capability-grill`'s Step 0 (Detect Mode and Target) does not HALT when no composing skill and no `$context` are present (expected in `interview` mode, not an error path).
- Documentation, examples, and the Composition Interface section must keep the standalone case as a first-class path, not an edge case bolted onto composed usage.

## Adoption Impact

- No adoption file changes: skill-internal behavior. `SKILL.md` (dataset + installed mirror) documents it inline ("decision Q8").
