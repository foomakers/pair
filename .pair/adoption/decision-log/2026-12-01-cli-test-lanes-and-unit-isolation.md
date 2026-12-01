# Decision: CLI test lanes and unit isolation

## Date

2026-12-01

## Status

Active

## Category

Convention Adoption

## Context

Card 742: module tests of `apps/pair-cli` spawned real processes/Git and relied on a temporary exclusion manifest. Prior guidance ([2026-07-08 colocation](2026-07-08-test-file-colocation-multi-module.md)) forbade standalone integration files.

## Decision

- **Module lane** (`pnpm test`, `*.test.ts`, colocated with the owner module): no real subprocess; guarded per test by `src/test-utils/unit-boundary-guard.ts`. Boundaries injected or in-memory.
- **Integration lane** (`pnpm test:integration`, `*.integration.test.ts`, next to the owner): smallest set that observes a real process/disk/Git boundary. Standalone integration files are allowed for this purpose only.
- **E2E lane** (`pnpm test:e2e`, `*.e2e.test.ts`): genuine cross-command handoffs only, one per entry point (unchanged).
- **Smoke**: `scripts/smoke-tests/` via `pnpm smoke-tests`, separate from Vitest lanes.
- **Gate ownership**: `pnpm quality-gate` discovers all three Vitest lanes; lanes are disjoint (`PAIR_TEST_LANE`).
- Residual (transitional, tracked by card #742 T-8; AC-3/AC-6 open until then): the guard stubs `child_process` only, so module-lane files using real temp dirs/disk are unguarded; files in `apps/pair-cli/unit-boundary-allowlist.json` still spawn processes in the module lane (workflow host/refinement/configuration/validate, spawn guards, card-board). Shrink-only; new entries are not allowed. T-8 extends the guard to filesystem/Git/service I/O and empties the allowlist.

## Amends

[2026-07-08 colocation ADL](2026-07-08-test-file-colocation-multi-module.md): the "no standalone integration-test file" rule now applies to module tests only; real-boundary tests live in `*.integration.test.ts` as above.

## Evidence (same host, `vitest run`, default workers)

| | Baseline (T-1) | Final |
| --- | --- | --- |
| Module lane wall | 33.7 s (single run) | 16.4 s (median of 3) |
| Module files / cases | 170 / 2452 | 168 / 2531 |
| Integration lane | 2 files / 3 cases | 20 files / 219 cases, 26.6 s |
| E2E lane | 1 / 3 | 1 / 3, 1.3 s |
| Exclusion manifest | 64 (planning) → 14 | removed |

Slowest module files now: spawn-idle-guards 11.6 s (real engine stubs, allowlisted), workflow-host 9.2 s, workflow-refinement 7.3 s. Suite under the 60 s budget; per-test <100 ms not met for the allowlisted files.

Reproduce: `pnpm --filter @pair/pair-cli exec vitest run [--coverage --coverage.reporter=json-summary]`, lanes via `PAIR_TEST_LANE=integration|e2e`. Baseline = `6ac4770fb` (pre-#742), head = this PR; same host.

| | Baseline | Head |
| --- | --- | --- |
| Module wall, 3 runs (this PR head) | 33.7 s (T-1, single run) | 15.8 / 16.4 / 16.9 s, median 16.4 s |
| Module cases | 2452 (73 failing in detached baseline worktree: unbuilt artifacts/cache EACCES, environment only) | 2531 pass |
| Coverage lines / functions / branches (module lane) | 89.02 / 90.82 / 89.54 | 91.18 / 92.57 / 89.58 |
| Coverage lines (integration lane alone) | n/a | 43.2 |
| Coverage lines (e2e lane alone) | n/a | 28.3 |

Case reconciliation (module 2452 → 2531): +79 net after moving real-I/O cases to integration (219), deleting obsolete per-copy host-recovery cases, and consolidating run modules with outcome tables (T-3/T-4/T-5/T-6). Lane coverage is per-lane, not merged. Bottleneck tuning: the 3 slowest files above are the remaining outliers; all spawn or poll real processes and are tracked for T-8. Mutation: not measured.

## Alternatives Considered

- **Keep the exclusion manifest**: hid real-boundary tests from the module lane without observing them anywhere; removed in T-6.
- **Fold real-boundary tests into module files**: keeps the colocation rule, but mixes slow/real cases with fast ones and defeats per-lane gating.

## Consequences

- Module lane is faster and guarded against real subprocesses; real boundaries are observed only in `*.integration.test.ts` and `*.e2e.test.ts`.
- Residual debt: 9 allowlisted spawning files; module-lane files still using real disk (`mkdtemp`) are not covered by the guard (it stubs `child_process` only). Follow-up needed for both.
- New real-boundary tests go in the integration lane, not the module lane.

## Adoption Impact

- `adoption/tech/way-of-working.md`: lane placement line.
- `.pair/knowledge/guidelines/code-design/code-organization/file-structure.md`: Co-location Rules cross-reference to this ADL.
- `.pair/llms.txt`: regenerated.
