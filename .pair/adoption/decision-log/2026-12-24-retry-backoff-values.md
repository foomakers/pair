# Decision: transient retries back off 5 s × 2, capped at 5 min

## Date

2026-12-24

## Status

Active

## Category

Process Decision

## Context

Story #918: a short outage burned every attempt in seconds. Values decided by the maintainer on the card.

## Decision

- Base 5 s, factor 2, cap 5 min, jitter up to 10%; project values in `pair.config.json` `engine.backoff`, not in workflow YAML (per ADR-043).
- Applies to step `retries` and the batch automatic resume, for transient reasons only. Budgets unchanged; credits keep only their cool-off.
- `Retry-After` within the cap is a minimum; beyond it, no new attempt (longer waits: #922).
- The due time is saved in `state.json` (`waitingForRetry`).

## Alternatives Considered

- **Derive the due time from the state file's mtime**: every write moves it.
- **Charge the automatic-resume budget at planning**: an interrupted wait would spend an attempt.
