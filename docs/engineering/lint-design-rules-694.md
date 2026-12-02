# Design-rule lint audit (#694)

Revision base: `ca043a268` (main). Oxlint 1.95.0, shared config `tools/oxlint-config/base.json`.

## Ledger (AC-1)

Source: `design-rules.md` anti-pattern examples (introduced `a387fd134`, #223) are illustrative and some no longer exist; occurrences below are real code, `revision:path:line`. No review examples were audited (none cited in the card).

| Rule | Pattern | Occurrence (revision:path:line) | Harm | Guidance | Legitimate form | Cause group |
| --- | --- | --- | --- | --- | --- | --- |
| DR-1 | God module (15+ exports) | `ca043a268:apps/website/lib/docs-staleness-check.ts:30` (57 exports; also `packages/knowledge-hub/src/tools/skills-conformance-check.ts`, 50) | unrelated concerns change together | design-rules DR-1 / SRP | one file per responsibility | module shape |
| DR-2 | Static-only namespace class | `3cb1695b5:packages/content-ops/src/markdown/link-processor.ts:42` (`LinkProcessor`, 18 static methods; since refactored) | ceremony, no state/polymorphism | design-rules DR-2 | module named exports; class with instance state | module shape |
| DR-3 | Optional-bag dispatch (`Partial<A&B>` + `!`) | `f0e9b5847:packages/content-ops/src/ops/movePathOps.ts:180` (`MoveCtx`; since refactored) | compiler cannot narrow, `!` at each use | design-rules DR-3 | discriminated union | type safety |
| DR-4 | Split files without barrel | `ca043a268:packages/content-ops/src/ops/` (12 sibling modules, no `index.ts`; deep imports at `packages/content-ops/src/index.ts:50`). The `ops/widget-*` example in `design-rules.md` has no occurrence in history | public API unclear | design-rules DR-4 | folder + `index.ts` (e.g. `ops/copy/index.ts`) | module shape |

## Candidate evaluation (AC-2)

Same revision, report-only (`oxlint -D <rule>`) on `src` of pair-cli, content-ops, workflows, knowledge-hub, dev-tools. #693 baseline: zero findings on the adopted set. #750 controls (`pair-domain` nullable-domain-property) cover optional/nullable domain properties only; no overlap with DR-1/2/4. Overlap with DR-3's `!` is partial (see below), left to #750's ratchet.

| Candidate | Rule | Distinct findings | False positives | Scope | Disposition |
| --- | --- | --- | --- | --- | --- |
| DR-2 | `typescript/no-extraneous-class` (existing rule) | 0 | 0 (class with instance state passes; fixture) | all packages, same override as other base rules | **Enforce** |
| DR-3 | `typescript/no-non-null-assertion` | 494 (137 non-test in pair-cli+packages) | most are legitimate narrowing after checks/tests; rule flags the symptom, not `Partial<A&B>` | n/a | **Defer**: too noisy; needs a type-aware rule; review judgement |
| DR-1 | `eslint/max-lines` 300 | 135 | size ≠ mixed responsibilities | n/a | **Leave to review** (recognition needs "and" summary) |
| DR-4 | none | n/a | n/a | n/a | **Leave to review** (needs import-graph, not a local check) |

Optional trials from #693, compared: typed rules (`no-floating-promises`, `no-misused-promises`, `lint-migration-693.md` §Additional checks) target async mistakes, not `Partial<A&B>` narrowing; they need a production type-aware project and add +0.02…+0.6 s, deferred there. They confirm DR-3 needs a type-aware rule. The Cloudflare preset (§Cloudflare preset) was rejected (228 rules, policy change, Node 22.18+); it adds nothing for DR-1/2/4 beyond what is enforced here.

Tool startup succeeded for every trial (finding counts above are real diagnostics).

## Rollout (AC-3, AC-4)

- Rule: `typescript/no-extraneous-class: error` in `tools/oxlint-config/base.json` (applies to `**/*.{js,mjs,cjs,ts,tsx}` override, tests included). Out-of-scope files keep existing policy (fixture control: a static-only class under `dist/`, ignored, stays unreported).
- Fixture: `scripts/dev/contracts/oxlint-policy.test.mjs` `#694 DR-2…` — bad `Paths` reported at `bad.ts:1`, module function and stateful class pass, ignored `dist/` class unreported.
- Local/CI entry point: `pnpm exec turbo lint --force` → 7/7 tasks green, zero findings on real sources (clean control). Intended failure: fixture above exits 1.
- Runtime (turbo lint --force, 3 runs): off 6.58/6.13/6.82 s; on 7.54/7.41/6.60 s — medians 6.58 → 7.41 s = +0.83 s (~13%). Only 3 samples on a shared host: indicative, not a precise cost. Accepted as small absolute (<1 s) for one rule; re-measure if gate time becomes a concern.
- #750 control triage: R14 fixture (`domain-semantic.test.mjs`, subclass case) declared `class Base {}`, flagged by DR-2 in the fixture workspace (CI build red). Fixed in fixture (instance field `kind = 1`), not by exemption: policy stays uniform, #750 assertions unchanged. Other #750 fixtures: no extraneous classes.
- Exceptions: none needed. Legitimate namespace need → `// oxlint-disable-next-line typescript/no-extraneous-class -- reason`.
- Disable/rollback: remove the rule line from `base.json`.
- Awaiting maintainer decision: DR-3 (type-aware rule or ratchet à la `domain:check`).
