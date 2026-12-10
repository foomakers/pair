# Decision: Skill naming verb taxonomy — verify / assess / analyze (analyze-* for report skills)

## Date

2026-07-13

## Status

Active

## Category

Convention Adoption

## Context

Skill verb prefixes signal effect. `verify-*` (verify-quality, verify-done, verify-adoption) = conformance pass/fail. `assess-*` was overloaded: (a) 8 decision skills (assess-stack, -architecture, -methodology, -pm, -testing, -infrastructure, -observability, -ai) that **propose an adoption choice** (output-only, persisted by `/pair-capability-record-decision` per ADR-009); (b) 2 report skills (assess-debt, assess-code-quality) that **only report**, propose nothing, never block a PR. One verb for both blurred reader/router expectations and made `assess-*` descriptions hard to tell apart (#313 finding).

## Decision

Three-verb taxonomy for capability skills, one verb per operation:

- **`verify-*`** = conformance pass/fail against a standard.
- **`assess-*`** = evaluate options and **PROPOSE** an adoption choice; output-only proposal, persisted by `/pair-capability-record-decision` (ADR-009).
- **`analyze-*`** = analyze and **REPORT** only; proposes no adoption decision, creates nothing, never blocks a PR.

Rename the 2 report skills to the `analyze-*` verb:

- `assess-debt` → **`analyze-debt`**
- `assess-code-quality` → **`analyze-code-quality`**

Applies to dataset (`packages/knowledge-hub/dataset/.skills/capability/`) and installed mirror (`.claude/skills/pair-capability-*`), via `git mv`. **Rename only**, no behavior change; both stay output-only (ADR-009). Corpus stays at 35 skills.

## Alternatives Considered

- **Keep `assess-*` for all 10**: Rejected: keeps the ambiguity; report skills mis-signal that they might write/decide.
- **Fold the 2 report skills under `verify-*`**: Rejected: they produce a graded report, not a pass/fail verdict; `verify-*` implies a gate, debt never blocks a PR (R7.2).
- **A `report-*` verb instead of `analyze-*`**: Rejected: "analyze" names the operation, "report" only the artifact.

## Consequences

- The verb alone tells whether a skill gates (verify), proposes a decision (assess), or only reports (analyze); report skills leave the `assess-*` near-clone cluster (#313 T3/T7).
- Cross-references moved in lockstep (#313/T8): router catalog + cascade, `/pair-process-review` composition contract, skills-guide + Migration Notes, skills-catalog, writing-skills naming table, eval trigger-prompts, #224 conformance test.
- Point-in-time records predating the rename (ADR-009, 2026-07-12 eval baseline) keep old names; the forward mapping lives in skills-guide Migration Notes and this ADL.

## Adoption Impact

- Renamed skill dirs (dataset + mirror): `capability/analyze-debt/`, `capability/analyze-code-quality/`; `.claude/skills/pair-capability-analyze-debt/`, `.claude/skills/pair-capability-analyze-code-quality/`.
- Cross-references updated: `next` router (catalog rows + cascade row 14, category "Analysis"); `process/review` (required composed skill `/pair-capability-analyze-debt`); `skills-guide.md` (new "Analysis Skills" group; Verification = only the 3 `verify-*`; `manage-flags` → Operational; Code Quality bucket dissolved; Migration Notes entry); `apps/website/content/docs/reference/skills-catalog.mdx` (new "Analysis Capabilities" section); `apps/website/content/docs/concepts/skills.mdx`; `apps/website/content/docs/contributing/writing-skills.mdx` (verb taxonomy row + rule); `packages/knowledge-hub/eval/trigger-prompts.json` (family `analyze-report`); `packages/knowledge-hub/src/conformance/assess-output-only.test.ts` (analyze-* output-only + analyze-debt no scan-mode).
- Complements (does not amend) [adr-009-assess-output-only](../tech/adr/adr-009-assess-output-only.md) (assess-*/analyze-* output-only; `/pair-capability-record-decision` sole adoption writer). No dataset mirror (decision-log ADLs are adoption-only).
