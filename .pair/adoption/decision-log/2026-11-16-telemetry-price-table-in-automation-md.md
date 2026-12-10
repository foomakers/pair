# Decision: telemetry price table lives in `automation.md` `## Telemetry`, USD per million tokens

## Date

2026-11-16

## Status

Superseded by [ADR-033](../tech/adr/adr-033-workflow-run-telemetry-file.md).

## Category

Process Decision

## Decision

Fenced `json` block in the adopting project's `automation.md` `## Telemetry`: `{"prices": {"<model-id>": {"fresh", "cached", "out"}}}`, USD per million tokens; absent, malformed or incomplete ⇒ model unpriced, cost `not measured`, never estimated (story #661 AC-4). Parsed by `telemetry-policy.ts`. Overturn: move to `pair.config.json` if #617 owns per-model settings.
