# Design-rule lint audit (#694)

Revision base: `ca043a268` (main). Oxlint 1.95.0, shared config `tools/oxlint-config/base.json`.

## Ledger (AC-1)

Source: annotated anti-pattern examples in `design-rules.md` (introduced `a387fd134`, #223); occurrences resolved to their origin commit (the code was refactored away, so examples are history, not live files).

| Rule | Pattern | Occurrence (revision) | Harm | Guidance | Legitimate form | Cause group |
| --- | --- | --- | --- | --- | --- | --- |
| DR-1 | God module (15+ exports) | `copyPathOps.ts` (`f0e9b5847`) | unrelated concerns change together | design-rules DR-1 / SRP | one file per responsibility | module shape |
| DR-2 | Static-only namespace class | `LinkProcessor`, 18 static methods (`3cb1695b5`) | ceremony, no state/polymorphism | design-rules DR-2 | module named exports; class with instance state | module shape |
| DR-3 | Optional-bag dispatch (`Partial<A&B>` + `!`) | `MoveCtx` (`f0e9b5847`) | compiler cannot narrow, `!` at each use | design-rules DR-3 | discriminated union | type safety |
| DR-4 | Split files without barrel | `ops/widget-*` (`f0e9b5847`) | public API unclear | design-rules DR-4 | folder + `index.ts` (e.g. `kb-manager/index.ts`) | module shape |

## Candidate evaluation (AC-2)

Same revision, report-only (`oxlint -D <rule>`) on `src` of pair-cli, content-ops, workflows, knowledge-hub, dev-tools. #693 baseline: zero findings on the adopted set. #750 controls (`pair-domain` nullable-domain-property) cover optional/nullable domain properties only; no overlap with DR-1/2/4. Overlap with DR-3's `!` is partial (see below), left to #750's ratchet.

| Candidate | Rule | Distinct findings | False positives | Scope | Disposition |
| --- | --- | --- | --- | --- | --- |
| DR-2 | `typescript/no-extraneous-class` (existing rule) | 0 | 0 (class with instance state passes; fixture) | all packages, same override as other base rules | **Enforce** |
| DR-3 | `typescript/no-non-null-assertion` | 494 (137 non-test in pair-cli+packages) | most are legitimate narrowing after checks/tests; rule flags the symptom, not `Partial<A&B>` | n/a | **Defer**: too noisy; needs a type-aware rule; review judgement |
| DR-1 | `eslint/max-lines` 300 | 135 | size ≠ mixed responsibilities | n/a | **Leave to review** (recognition needs "and" summary) |
| DR-4 | none | n/a | n/a | n/a | **Leave to review** (needs import-graph, not a local check) |

Tool startup succeeded for every trial (finding counts above are real diagnostics).

## Rollout (AC-3, AC-4)

- Rule: `typescript/no-extraneous-class: error` in `tools/oxlint-config/base.json` (applies to `**/*.{js,mjs,cjs,ts,tsx}` override, tests included). Out-of-scope files keep existing policy.
- Fixture: `scripts/dev/oxlint-policy.test.mjs` `#694 DR-2…` — bad `Paths` reported at `bad.ts:1`, module function and stateful class pass.
- Local/CI entry point: `pnpm exec turbo lint --force` → 7/7 tasks green, zero findings on real sources (clean control). Intended failure: fixture above exits 1.
- Runtime (turbo lint --force, 3 runs): off 6.58/6.13/6.82 s; on 7.54/7.41/6.60 s — within noise (≈ +0.3 s median, one rule).
- Exceptions: none needed. Legitimate namespace need → `// oxlint-disable-next-line typescript/no-extraneous-class -- reason`.
- Disable/rollback: remove the rule line from `base.json`.
- Awaiting maintainer decision: DR-3 (type-aware rule or ratchet à la `domain:check`).
