# @pair/dev-tools

## 0.5.0

### Minor Changes

- [#620](https://github.com/foomakers/pair/pull/620) [`29baf58`](https://github.com/foomakers/pair/commit/29baf5859be54f808c996eea8daee95105e5c8b1) Thanks [@rucka](https://github.com/rucka)! - Test audit and gates (US-613): `pnpm --filter @pair/dev-tools test-audit` regenerates `test-audit/` (baseline from 3 seeded runs, U1–U8 classification with `not measured` for unsupported signals, reconciled per-module/level report, removal plan); gates G1–G8 with one config (`docs/testing/test-policy.config.json`), staged rollout (report-only default) and bypass labels. KB: behavior-first test guideline, Testing rules in AGENTS.md, Test plan section in the user-story template. Seven no-assertion tests gained explicit assertions; three order-dependent tests quarantined.

- [#628](https://github.com/foomakers/pair/pull/628) [`e6ffd34`](https://github.com/foomakers/pair/commit/e6ffd3421820e2a3f14e78b3e81ff935778448f3) Thanks [@rucka](https://github.com/rucka)! - Test-audit measurement for the speed card (US-625): `test-audit:baseline` now also runs the `node:test` suites (`.claude/workflows`, `scripts`, `qa`) and the Playwright targets (brand-ct, website-ct, website-e2e) and reports per-file and per-suite-type durations (`baseline.ts summary`); `test-audit:prepush` times each step of the root `quality-gate` (the pre-push hook). Fixes the raw store not being created on a root where no vitest package ran first.

### Patch Changes

- [`3337880`](https://github.com/foomakers/pair/commit/33378806b960855cd2f19e45b07df0c485818b5b) - `FileSystemService` gains `appendFile` and the sync primitives migrated code needs (+ in-memory double). Ordinary `fs` use in pair-cli, website, dev-tools and knowledge-hub tools now goes through it. New root gate `direct-fs:check`: every direct `fs` dependency needs an exact-path reasoned-exception entry in `docs/engineering/direct-fs-inventory.json`; unlisted, stale, unresolved or `deferred-migration` entries fail.
