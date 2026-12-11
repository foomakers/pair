# Decision: ADR naming converges on sequential `adr-NNN-<topic>.md`

## Date

2026-07-12

## Status

Active

## Category

Convention Adoption

## Context

Two ADR naming conventions coexisted: sequential `adr-NNN-<topic>.md` (majority) and date-based `YYYY-MM-DD-<topic>.md` (3 legacy ADRs: canonical-states, map-subdomains, quality-model). `record-decision`'s `SKILL.md` documented the date-based form (stale vs. actual practice; corrected via story #224, PR #310).

## Decision

ADR filenames are sequential `adr-NNN-<topic>.md`; ADR H1 is `# ADR-NNN: <Title>`. The 3 legacy ADRs were renamed, in chronological order, to `adr-011`, `adr-012`, `adr-013` (`009`/`010` were claimed by in-flight branches #224/#310 and #313-T2); `adr-011`..`adr-014` H1s corrected to `# ADR-NNN: <Title>`. Numbering is final for `adr-001`–`adr-014`. `adr/2026-07-12-ai-generated-template-contracts.md` (story #292) became `adr-016-ai-generated-template-contracts.md` (H1 `# ADR-016: ...`; `015` was taken by #227's `adr-015-security-deterministic-layer-not-a-skill.md`); code comments citing it now cite `adr-016-ai-generated-template-contracts.md`.

Dual convention, do not unify: ADR/DDR are sequential (`adr-NNN`/`ddr-NNN`: supersede chains, cited by number elsewhere, e.g. "adr-012"); ADL/Analysis-Log are date-based `YYYY-MM-DD-<topic>.md` (chronological log, ADL referenced by topic, Analysis-Log never superseded; recency-sortable).

`decision-records.md` (root `.pair/knowledge/guidelines/collaboration/` + `packages/knowledge-hub/dataset/` mirror) had drifted to "ADR and ADL use date-based naming"; its table's "File naming" row and "File Naming Convention" section now state ADR sequential (like DDR), ADL date-based.

## Alternatives Considered

- **Renumber to `adr-009`/`adr-010`/`adr-011`** (no gap): rejected — those numbers existed with different content on open branches; guaranteed collision on merge.
- **Wait for #224/#310 to merge**: rejected — rename independent and low-risk; waiting adds no value.
- **Leave legacy ADRs date-based**: rejected — two conventions, no rule for new ADRs.
- **All sequential**: rejected — ADL/Analysis-Log would need one shared counter in `decision-log/` across two categories, fragile under concurrent additions, no citability benefit.
- **All date-based**: rejected — renames 14+ ADRs and rewrites every numeric cross-reference to fix a documentation bug.

## Consequences

- Single rule: sequential for ADR/DDR, date-based for ADL/Analysis-Log, matching `record-decision`'s documentation.

## Adoption Impact

None — repo-internal file-naming; no `adoption/tech/*` change.
