# Decision: regression replay placement

## Date

2026-11-26

## Status

Active

## Category

Process Decision

## Context

[#756](https://github.com/foomakers/pair/issues/756) needs one discoverable owner per regression. The package round-trip smoke scenario already owns the actual artifact check. The fault injection needs a delegating CLI, a scratch archive, and a separate invocation per fault.

## Decision

Keep module and real-boundary witnesses in their owning suites. Keep a dedicated replay when a fault requires different fixtures, orchestration, or timing. Use `regression/<behavior>.replay.<ext>` relative to the owning package or runner directory. Record how to run it in the regression inventory.

## Alternatives Considered

- Duplicate ordinary witnesses in a regression suite. This would give two owners the same failure and make future changes harder to reconcile.
- Add replays to normal test discovery. The replay would repeat checks already exercised by CI and consume extra runs to validate fault injection.

## Consequences

The package round-trip replay uses the existing smoke assertion and keeps four explicit modes. Legacy cycle and CLI-specific witnesses remain recorded at their current paths while the owning cards reconcile their replacements.

## Adoption Impact

[Way of Working](../tech/way-of-working.md#regression-tests) links the maintained inventory and records the placement rule.
