# ADR-044: Run any workflow over a root from the session

## Status

Accepted

## Date

2026-12-15

## Context

Story #849. `pair-cli run <workflow> --root` selects, orders and schedules cards for every workflow, but `/pair-workflow-run` documented `--root` for `delivery` only, as a CLI passthrough. Session-only hosts (Claude Code web) had no batch path. Follow-up to ADR-031 (workflows package and hosts); resume rules from ADR-043.

## Decision

- `/pair-workflow-run <workflow> --root <id>` works for every workflow. Default mode runs `pair-cli run <workflow> --root <id>`, forwarding `--parallel`, `--config`, `--engine`, `--no-resume`.
- `--in-session` runs one subagent run per card through `workflow.mjs` (`start/next/record/renew/stop`), no `pair-cli`.
- Selection stays shared. `@pair/workflows` owns the status filter, `order`, `dependencyGraph` and the pure scheduling rules (`blockedBy`, `startable`); `pair-cli` and the new `workflow.mjs select` command both call them. Only the host-neutral part moved: run-directory summaries, pooling and polling stay in `pair-cli`'s `workflow-batch.ts` because they depend on its host I/O.
- `select` resumes unfinished runs first (ADR-043), honours `--no-resume`, refuses `--card` with `--root`, and reports "none selected" as success.
- Approval stays explicit: only a user `approve` or `reject:<note>` answers one in-session; otherwise the card parks and resumes by run ID.

## Consequences

- One selection implementation; the session cannot drift from `pair-cli`.
- In-session parallelism is bounded by `--parallel` and the host's subagent nesting limit.
