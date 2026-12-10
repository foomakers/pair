# Decision Log: Tier 2 is realized at the STAGE level, and `next.context: reuse` degrades to `fresh` under a process realization

## Date

2026-09-22

## Status

Active

## Category

Architectural Decision Amendment

## Context

Amends [ADR-021](../tech/adr/adr-021-fan-out-three-realizations.md) (Decision §1, the tier table) without superseding it.

ADR-021 put the **external driver** at tier 2: *"`pair run` (#451): a headless process per iteration
on a chosen engine, re-invoking on the continue-token."* The unit of a tier-2 iteration was **one
skill invocation**.

US-487 changes what an iteration IS. `pair-cli run --card <id>` drives
the *delivery cycle* — `resolve → spawn one engine process for the due stage → resolve → …` — so the
unit is now **one cycle stage** (`prepare`, `validate`, `implement`, `green`, `verify`), not one
skill. The rules still live in one place (`cycle-state.mjs` / `cycle-dispatch.mjs`, shipped inside
`pair-workflow-cycle`, located through the installed-skills registry — never a second copy inside
`pair-cli`), exactly as the epic's "one rule authority, N realizations" invariant requires.

## Decision

**1. Tier 2 is realized at the stage level.** ADR-021's tier table should be read as: *a headless
process per **unit of work**: one loop iteration for `run --skill`, one delivery-cycle stage for
`run --card`*. Same tier and trade-off; only granularity differs.
Nothing about the preference order, the perimeter, the autonomy opt-ins or the merge gate changes.

**2. `next.context: reuse` degrades to `fresh`, and the run says so once.** The in-session
coordinator (`pair-workflow-cycle`, tier 1) can honour a `reuse` transition by resuming the SAME
subagent, so consecutive stages share a session. A process realization cannot: there is no session to
resume once the process has exited. `pair-cli` therefore treats `reuse` as `fresh` and prints that
fact once per run, rather than pretending to honour it or failing on it.

**This makes tier 2's isolation stricter than tier 1's, never weaker** — the same asymmetry ADR-021
§2 already states ("Tier 2 is not a lesser tier 1 … it respects §3's context-isolation invariant
*more strongly*"). What is lost is continuity, not safety: a stage re-reads its predecessor's context from the
handoff on disk. The handoff is the authority for every stage outcome (a process's own terminal event
decides only the *process* outcome), so nothing that decides the cycle travels through the session.

**3. The operator is told, once, not per stage.** A per-stage notice would be noise on a
forty-dispatch cap; silence would leave tier 1 vs tier 2 differences unexplained. One line, in the transparency block that already
prints engine, skills path, run directory, worktree root, `runId`, the `--rounds` bound and the
dispatch cap before anything spawns.

## Consequences

**Benefits**

- `pi` and `opencode` complete the whole delivery cycle, not only the fix-and-review half.
- The tier-1 vs tier-2 trade-off is stated: session continuity against isolation strictness.

**Trade-offs and limitations**

- A stage that genuinely needs its predecessor's in-session context costs more under tier 2: a fresh
  process and a handoff re-read (small against a stage's wall-clock).
- ADR-021 §2's note that **tier 2 has no per-run card exclusion** is unaffected by this amendment and
  still holds. `run --card` is single-card by construction; the gap remains for `run --skill`.

## Related

- [ADR-021](../tech/adr/adr-021-fan-out-three-realizations.md) — the tier table this amends.
- [ADR-024 (b)](../tech/adr/) — PR entry goes straight to `verify`, no `prepare` before it.
- US-486 — the tier-1 in-session coordinator whose rules this realization reuses unchanged.
- US-488 — per-stage engine/model/effort profiles; until it lands, every stage of a `run --card`
  invocation runs on the one resolved engine.
