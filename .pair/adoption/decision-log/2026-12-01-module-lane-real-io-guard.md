# Decision: Module lane forbids real subprocess, fs writes and network

## Date

2026-12-01

## Status

Active

## Category

Non-architectural (testing)

## Context

Story 742, T-8. The module-lane guard only blocked `child_process`; run-engine tests still created real temp dirs, and a spawner allowlist remained.

## Decision

- Module lane (`vitest run`) guard blocks `child_process` spawners, mutating `fs`/`fs.promises` calls (sync, callback, promise), `http(s).request/get`, `net.connect` and `fetch`. Reads stay open so the runner and fixtures load. Installed per test in `vitest.setup.ts`.
- Cases whose behavior is observable only through real disk/process I/O (card lock, run engine workflow/include/host/refinement/validate suites) move to `*.integration.test.ts`, run by `pnpm test:integration` in the quality gate.
- Boundaries a module test can fake stay in the module lane (e.g. the host adapter's temp request body in `host-pm-recovery.test.ts`).
- `unit-boundary-allowlist.json` is removed; no per-file exemption remains.

Supersedes the "transitional allowlist" note of the #742 T-3..T-5 work. Amends the [July 8 colocation ADL](2026-07-08-test-file-colocation-multi-module.md): integration files are colocated with their owner but run in the integration lane.

## Consequences

Module lane stays fast and hermetic. mutation: not measured (no tool adopted).
