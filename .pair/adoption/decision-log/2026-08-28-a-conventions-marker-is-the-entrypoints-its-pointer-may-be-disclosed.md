# Decision: a convention's MARKER belongs to the entrypoint; its POINTER may be disclosed to a sibling

## Date

2026-08-28

## Status

Active

## Category

Convention Adoption

## Context

Story #251 adds a corpus-wide obligation: each of the twelve skills representing a [catalogued process step](../../knowledge/guidelines/technical-standards/ai-development/step-catalogue.md) declares its step id inline and points at the [process-profile gate](../../knowledge/guidelines/technical-standards/ai-development/skill-conventions/process-profile-gate.md). Both halves are checked by `skills:conformance`.

`/pair-process-brainstorm` carries a **fixed progressive-disclosure byte budget** on its entrypoint (28 KiB, measured on the installed mirror — `brainstorm-phases.test.ts`), with ~194 B of headroom; the pointer's relative path alone is ~117 B. A corpus-wide obligation collided with a per-skill budget whose own instruction is *"raise the budget only together with another disclosure split"*: it bounds **the file an assistant loads**, so that new material gets disclosed rather than accumulated.

## Decision

**The marker is the entrypoint's obligation; the pointer is the skill's.**

- `<!-- process-step: id=… -->` must appear in `SKILL.md` itself: an assistant loading the entrypoint must be able to tell which step it is holding — that fact cannot be one indirection away.
- The **convention pointer** (and any prose around it) may live in `SKILL.md` **or in any markdown disclosed beside it** in the skill's own directory. `checkStepMarkers` resolves the obligation over the whole skill directory — the mirror of the rule `checkApprovalSignalInSubDocs` applies in the other direction (a sub-doc's round is checked against its owning `SKILL.md`).

Applied: `/pair-process-brainstorm` keeps a marker plus a one-line pointer in `SKILL.md`; its half of the convention — the composed-step degradation bullet and the direct-invocation gate — lives in `degradation.md`, the sibling that already owns "a composition brainstorm expects is missing". The budget was **not** raised (installed mirror: 28,643 B of 28,672).

## Alternatives Considered

- **Raise `BUDGET_BYTES`**: rejected. The guard's contract is that growth is paid for with a disclosure; raising it would retire the guard the first time it bit.
- **Disclose an existing brainstorm section (`## HALT Conditions`) to free room**: rejected. HALT conditions are normative, not reference material, and six existing conformance assertions slice that section out of `SKILL.md` — a brainstorm refactor inside an unrelated story.
- **Exempt brainstorm from the convention**: rejected. No catalogued step may be silently ungoverned.
- **Shorten the block until it fits (~194 B)**: rejected. The path alone is ~117 B, leaving a bare link and no sentence — the pointer would satisfy the grep and teach nothing.

## Consequences

- Adding this convention to a skill under a byte budget has a documented route that weakens neither the budget nor the convention; any future corpus-wide obligation facing the same collision uses the marker/pointer split.
- The guard reads every markdown in a skill's directory for the pointer, so a skill's disclosed reference files are part of its conformance surface — as the approval-round check already treats them.
- Brainstorm's entrypoint has ~29 B of headroom left: the next addition to that file must disclose something. That is the guard working, not this story's oversight.

## Adoption Impact

None. A KB/tooling convention: it changes `packages/knowledge-hub/src/tools/skills-conformance-check.ts` (`checkStepMarkers`) and the layout of `dataset/.skills/process/brainstorm/`, not any adopted decision. Recorded because `brainstorm/SKILL.md` carries a delta shaped unlike the other eleven.
