# Decision: macro-phase modes are a row-filter facade on `/pair-next`, not loop state and not skills

## Date

2026-10-06

## Status

Superseded by [ADR-031](../tech/adr/adr-031-workflows-package-and-hosts.md).

## Category

Process Decision

## Decision

`--mode <analysis|implementation|review>` is a row filter over the `/pair-next` cascade (intersected with scope and profile), one work unit per invocation, no `--steps`/`--until`; the mode-step table lives only in KB `macro-phase-modes.md` (ADR-017 §1 clarified).
