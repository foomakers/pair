# Decision: Classification/verdict output is a tag + 1-line summary with details collapsed, never a table dumped inline (D22)

## Date

2026-07-18

## Status

Active

## Category

Convention Adoption

## Context

"D22" is cited 5+ times across the skill corpus (`pair-process-review/SKILL.md` Composed Skills table and Security Review step, `pair-capability-assess-security/SKILL.md` frontmatter and Step 2, epic #208 AC5/"Related Documentation") but had no record, only epic #208's prose (AC5: "Classification on card = tag + 1 line, no tables in body"; R6.6: "Review template extended: ... 1 line each + `<details>`"). Story #227 (assess-security review-mode output) is the first end-to-end implementation; it should not cite an unrecorded decision.

## Decision

**Classification, assessment, and verdict output surfaces as a short tag/label plus a one-line summary; supporting detail (findings lists, rule breakdowns, tables) goes in a collapsed `<details>` block, never inline in the main body.** Applies to the PM-tool card (epic #208 AC5) and the PR review report's per-dimension sections (epic #208 R6.6). The verdict-first `code-review-template.md` (#228/PR #376) has a `## Verdict` line (risk tier + cost class + 1-line decision) and seven sections (input validation, output handling, authentication, authorization, introduced vulnerabilities, cost, architecture/coupling), each a 1-line verdict + `<details>`; security per #227.

Rationale: verdict at a glance, detail one click away. A reporting/UX convention, hence ADL, not ADR/DDR.

## Alternatives Considered

- **Leave it as an unrecorded, epic-body-only convention**: rejected — 5+ citations of "D22" with no resolvable record is drift.
- **Record it as part of sibling story #228 only**: rejected as the sole record — #227 already ships a D22 implementation; #228 can extend this ADL (`record-decision` Step 2 treats a matching topic as update-candidate).

## Consequences

- The "D22" citations in `pair-capability-assess-security/SKILL.md` and `pair-process-review/SKILL.md` resolve to this record.

## Adoption Impact

No `adoption/tech/*` update: output-format convention for the skill corpus and PM-tool cards.
