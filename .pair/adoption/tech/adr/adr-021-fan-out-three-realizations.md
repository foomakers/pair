# ADR-021: Fan-out is one capability with three realizations — in-harness, external driver, degraded

## Status

Superseded by [ADR-031](adr-031-workflows-package-and-hosts.md).

## Date

2026-08-24

## Decision

1. Fan-out is ONE capability with THREE realizations, taken in preference order: (1) in-harness (`Workflow`, Codex subagents), (2) external driver (`pair run`, headless process per iteration, portable baseline), (3) degraded (one card per invocation, continue-token). Amends [ADR-017](adr-017-automation-loop-pair-loop-over-atom.md) §4; retires its "No portable unattended loop" limitation.
2. Tier 2 has no per-run card exclusion: the one-card path does not read the prior audit to skip already-decided cards (see ADL [`2026-08-23-pair-loop-resumes-from-its-own-audit-file-not-a-checkpoint`](../../decision-log/2026-08-23-pair-loop-resumes-from-its-own-audit-file-not-a-checkpoint.md)).
