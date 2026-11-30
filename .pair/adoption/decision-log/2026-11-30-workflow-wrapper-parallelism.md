# Decision: Workflow wrapper parallelism

## Date

2026-11-30

## Status

Active

## Category

Process Decision

## Context

Story #706 AC-4: `pair-workflow-run` resolves parallelism when `parallel` is omitted. The Workflow sandbox has no filesystem access; the caller passes `policyText`.

## Decision

Wrapper reads only the global `## Max Parallelism` ceiling from `policyText`; absent or malformed value falls back to 1. Per-tier override lines are not applied. Explicit `parallel` wins. Full resolution stays in pair-cli (`readMaxParallelism`).

## Alternatives Considered

- Relay a script to resolve like batch's `autonomy-policy.mjs`: extra agent call per run, deferred until per-tier caps are needed.

## Consequences

Safe ceiling (never above adoption global, never above 1 when unknown). Upgrade: relay resolution when per-tier caps are required.
