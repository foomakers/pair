# Decision: Host quota wait cap

## Date

2026-12-25

## Status

Active

## Category

Process Decision

## Context

A spent host quota affects every card using that host. On 2026-12-24 the maintainer chose a configurable 70-minute default for [#922](https://github.com/foomakers/pair/issues/922) so an unattended batch can recover without failing each card.

## Decision

Use `engine.rateLimitWaitCapMinutes` beside `idleTimeout` in the project's `pair.config.json`. The CLI accepts nonnegative whole minutes. For a known reset at or within the cap, pause before the next host call or step launch. Beyond the cap, park unfinished cards with the reset time. Zero always parks on a future reset.

## Alternatives Considered

- A fixed limit prevents projects with shorter execution windows from choosing an earlier stop.
- A per-step setting would duplicate a limit shared by all cards and tie recovery to the frozen workflow configuration.

## Consequences

No configuration change is required. A shared wait spends no card budget. A resumed run checks the remaining time. The setting leaves [workflow selection and resume semantics](../tech/adr/adr-043-workflow-selection-and-resume-semantics.md) unchanged.

## Adoption Impact

[Workflow execution](../tech/architecture.md#workflow-execution) records the project setting, default and parking rule.
