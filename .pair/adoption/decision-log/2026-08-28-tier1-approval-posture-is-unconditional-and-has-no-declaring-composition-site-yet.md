# Decision: tier 1's `$approval` posture is unconditional, and tier 1 has no declaring composition site yet

## Date

2026-08-28

## Status

Active

## Category

Technical Decision

## Context

US-464 wires the seam #451 (the `pair run` driver, tier 2) and #410 (`$approval` itself, ADR-021) each shipped one side of: an unattended driver must thread `$approval=auto` into any composed skill that declares an approval round, on both tiers. Tier 1 (`.claude/workflows/pair-loop.js`) differs from the story on two counts:

1. **Posture source.** AC4 says tier 1 threads the signal "under its own autonomous/`## Auto-Advance` posture". `## Auto-Advance` is not an attendance signal — it decides whether a **review-approved card is merged** unattended. A project with `## Auto-Advance: (none)` (this repository's own policy) still runs `pair-loop` fully unattended through implement and review; it parks cards awaiting a human merge.
2. **No live composition site.** `pair-loop.js` names exactly two skills — `/pair-next` (Select phase) and `/pair-capability-verify-quality` (Advance phase) — and **neither declares `$approval`**. The other composition is `workflow('pair-implement-batch', …)`, a workflow delegate, not a skill invocation. Tier 1's exposure to the declaring family is **transitive**: `pair-loop.js` → `pair-implement-batch` → `/pair-process-implement` → `/pair-capability-assess-stack` (a declaring member).

The declaring family is the eleven skills ADR-021 converted: nine `assess-*` members with an approval round plus both `map-*`. `/pair-process-refine-story` and `/pair-process-bootstrap` are not in it — bootstrap's quick depth **passes** `$approval` to the family, and refine-story is the "untracked residual" ADR-021 records in its Trade-offs.

## Decision

1. **Tier 1's posture is unconditional `auto`, not gated on anything.** `pair-loop.js` is the unattended fan-out path itself (ADR-017 §4) — loaded only when a fan-out runner exists; the `pair-loop` skill's degraded one-card path never touches the file. Nobody is present, so there is no posture to read. A **deliberate asymmetry** with tier 2, which gates on `--autonomous` because `pair run` has an attended mode.
2. **`## Auto-Advance` is explicitly rejected as the gate**: it would leave the modal configuration (`(none)`) asking questions nobody can answer.
3. **Tier 1 lands the mechanism and its guard, not a live thread.** The family list and `approvalArgsFor()` live in the workflow's pure-helpers half and are applied at both real call sites, where they contribute nothing today. Threading the signal through `pair-implement-batch`/`/pair-process-implement` was **rejected**: neither declares `$approval`, so passing it would be the invented argument AC3/D18 forbids. Converting those two intermediaries is a corpus change to non-declaring skills, out of this story's scope.
4. **The signal is spelled `--approval auto` on both tiers**, not `$approval=auto` on tier 1 as AC4's prose suggests. `$approval` is the *documentation* form used in Arguments tables; the *invocation* form in this corpus is a flag, as tier 1's own prompts already spell borrowed values (`Run /pair-next --filter "…"`).

## Consequences

- The family list is duplicated by construction (TS in `apps/pair-cli/src/commands/run/invocation.ts`, JS in `.claude/workflows/pair-loop.js` + its dataset mirror), as `tech/automation.md`'s grammar already is. `tier-parity.test.ts` fails if the two lists disagree, and `invocation.test.ts` checks the list against the skills' own `## Arguments` tables — fail-closed, so the list cannot go stale silently.
- The asymmetry in item 1 is **asserted** in the parity corpus, in the shape it uses for its other declared divergences.
- Item 3 is asserted too: a test enumerates the skills `pair-loop.js` composes and requires each to receive nothing. When tier 1 grows a declaring composition site, that test fails instead of leaving a silent no-op.
- **Residual, unowned**: `/pair-process-implement` and `pair-implement-batch` still do not declare or forward `$approval`, so a card driven by tier 1 that reaches `/pair-capability-assess-stack` through them still hits an interactive round — the same class of residual ADR-021 recorded for `/pair-process-refine-story`, with no card filed.
