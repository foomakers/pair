# ADR-021: Fan-out is one capability with three realizations — in-harness, external driver, degraded

## Status

Superseded by [ADR-031](adr-031-workflows-package-and-hosts.md).

## Date

2026-08-24

## Decision

1. Fan-out is ONE capability with THREE realizations, taken in preference order (the tier table):
   1. **In-harness**: the harness's own fan-out primitive (`Workflow`, Codex subagents).
   2. **External driver**: `pair run` (#451): a headless process per iteration on a chosen engine, re-invoking on the continue-token. The portable baseline; `claude -p` and Codex are legitimate driver ENGINES, not competitors to tier 1.
   3. **Degraded**: one card per invocation, continue-token printed for a human/CI/cron.

   Amends [ADR-017](adr-017-automation-loop-pair-loop-over-atom.md) §4; retires its "No portable unattended loop" limitation.
2. Tier 2 is not a lesser tier 1: it respects ADR-017 §3's context-isolation invariant *more strongly* (fresh process per iteration). Tier 2 has no per-run card exclusion: the one-card path does not read the prior audit to skip already-decided cards (see ADL [`2026-08-23-pair-loop-resumes-from-its-own-audit-file-not-a-checkpoint`](../../decision-log/2026-08-23-pair-loop-resumes-from-its-own-audit-file-not-a-checkpoint.md)).

## Trade-offs

- Adding an engine remains a code change: the engine map ships as data inside `apps/pair-cli`, so moving it to the KB later is a source swap.
