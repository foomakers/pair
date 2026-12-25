# @pair/dev-tools

## 0.5.0

### Minor Changes

- [`99bb5f2`](https://github.com/foomakers/pair/commit/99bb5f2e101501ea14bfca7b26b5bf71aacce710) Thanks [@rucka](https://github.com/rucka)! - Test audit and gates (US-613): `pnpm --filter @pair/dev-tools test-audit` regenerates `test-audit/` (baseline from 3 seeded runs, U1–U8 classification with `not measured` for unsupported signals, reconciled per-module/level report, removal plan); gates G1–G8 with one config (`docs/testing/test-policy.config.json`), staged rollout (report-only default) and bypass labels. KB: behavior-first test guideline, Testing rules in AGENTS.md, Test plan section in the user-story template. Seven no-assertion tests gained explicit assertions; three order-dependent tests quarantined.

- [`992a3eb`](https://github.com/foomakers/pair/commit/992a3eb353a4f85450f972ec87d45f816dfbd4db) Thanks [@rucka](https://github.com/rucka)! - Test-audit measurement for the speed card (US-625): `test-audit:baseline` now also runs the `node:test` suites (`.claude/workflows`, `scripts`, `qa`) and the Playwright targets (brand-ct, website-ct, website-e2e) and reports per-file and per-suite-type durations (`baseline.ts summary`); `test-audit:prepush` times each step of the root `quality-gate` (the pre-push hook). Fixes the raw store not being created on a root where no vitest package ran first.

### Patch Changes

- [`f5e2480`](https://github.com/foomakers/pair/commit/f5e2480bfe1bf2522f9f371e727c5a39efda4442) - `FileSystemService` gains `appendFile` and the sync primitives migrated code needs (+ in-memory double). Ordinary `fs` use in pair-cli, website, dev-tools and knowledge-hub tools now goes through it. New root gate `direct-fs:check`: every direct `fs` dependency needs an exact-path reasoned-exception entry in `docs/engineering/direct-fs-inventory.json`; unlisted, stale, unresolved or `deferred-migration` entries fail.

- [`8d824fb`](https://github.com/foomakers/pair/commit/8d824fb47c6c2510f67ef354602cec8fdcef3360) Thanks [@rucka](https://github.com/rucka)! - `pnpm release` prints usage on `--help` and rejects unknown options, missing values and extra arguments before running anything, so neither publishes a release. `--version=X.Y.Z` is now honored.
