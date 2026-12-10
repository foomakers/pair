# Decision: Website coverage threshold is a realistic baseline, not 80%

## Date

2026-07-12

## Status

Active (amended 2026-07-12 — thresholds gate CI)

## Category

Process Decision

## Context

Story #199, finding P1.2: add 80% coverage thresholds to `apps/website` and `packages/brand` vitest configs (the `@pair/content-ops` bar).

`packages/brand` measures 84.5% lines (dev harness included; `dev/App.tsx` unit-tested at 100%): takes 80% cleanly.

`apps/website` measures ~9.9% lines: a Next.js docs app validated mainly by Playwright component (`ct`) and e2e suites. An 80% unit gate would break `pnpm --filter @pair/website test:coverage` or push low-value unit tests onto e2e-covered UI.

## Decision

- `packages/brand`: 80% global thresholds (lines/statements/functions/branches).
- `apps/website`: baseline floors instead of 80% — lines 9, statements 9,
  functions 40, branches 60, just below measured (9.9 / 9.9 / 47.2 / 66.2).
- Committed baseline `reports/coverage-baseline.json` (P1.4) records current
  totals for all three packages. Raise website floors toward 80% as unit
  coverage of testable (non-page) modules grows.
- Thresholds gate CI: `.github/workflows/ci.yml` step `Run coverage thresholds
  (brand, website)` runs `pnpm turbo test:coverage --filter=@pair/brand
  --filter=@pair/website` after `Run tests`; a regression below either
  package's `coverage.thresholds` fails the job (v8 provider exits non-zero).
  `pnpm quality-gate` runs `test`, not `test:coverage` (separate gate).

## Alternatives Considered

- **Force 80% on website now**: rejected — breaks the coverage command, incentivizes low-value unit tests.
- **No threshold on website**: rejected — loses regression protection.
- **Count only shipped code on brand (exclude dev/)**: rejected — dev harness is genuinely unit-tested
  (`dev/App.test.tsx`); excluding it understates brand (76.8%).

## Consequences

- `apps/website/vitest.config.ts` and `packages/brand/vitest.config.ts` gain a
  `coverage` block extending `coverageConfigDefaults.exclude`, emitting a
  `json-summary` reporter, with the thresholds above.
- `reports/coverage-baseline.json` is the committed trend baseline.
- Website's floor is a debt marker, not the target.

## Adoption Impact

- No change to `adoption/tech/tech-stack.md` (vitest + @vitest/coverage-v8 adopted) or the `way-of-working.md` Quality Gates registry (CI coverage step is separate from `pnpm quality-gate`). This ADL plus the CI diff record the policy.
