# ADR-030: Workflow profile over layered run defaults

## Status

Superseded by [ADR-034](adr-034-workflow-configuration-files.md).

## Date

2026-11-15

## Decision

`run.agents` declares `command`, `args`, `model`, `idleTimeout`; `run.defaults` declares `engine`, `model`, `idleTimeout`; `workflow-profile.mjs` owns stage precedence.
