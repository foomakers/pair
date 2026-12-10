# Decision: `tech/risk-matrix.md` gets a Criticality Table + a change-risk override — the KB defaults were producing zero `risk:green` in a month+ of real history

## Date

2026-08-14

## Status

Active

## Category

Adoption Delta

## Context

Every classified issue/PR in this repo (403 items, 73 classified): **zero** `risk:green` — 75% yellow, 25% red. Tier = `max` of 5 dimensions (quality-model §3.2); two KB defaults compound here:

1. **Service/domain criticality** (§3.1): no `## Criticality Table`, so every diff resolved to the file-absent default (**Medium**), never Low.
2. **Change/diff risk** (§3.1): "touches multiple modules or shared code" (yellow) fires on nearly every skill change, because this repo mirrors every KB skill/guideline into two trees (`packages/knowledge-hub/dataset/**` → `.claude/skills/**` / `.claude/workflows/**` / `.claude/agents/**` / root `AGENTS.md`/`CLAUDE.md`), guarded byte-equal by `mirror-guard`/`workflow-mirror` tests — one authored change reads as "shared code".

`way-of-working.md` states **"High risk tolerance: quick rollbacks and fast recovery from errors"**, which zero-green contradicts. The dimensions and the `max` rule stay (KB default, unchanged); the gap is this project's unfilled adoption delta.

## Decision

1. **`## Criticality Table` added**: every deployable in this monorepo (`apps/pair-cli`, `apps/website`, `packages/content-ops`, `packages/dev-tools`, `packages/knowledge-hub`, `packages/brand`) at **Low** — none handles money/credentials/PII, none is a live service whose outage is visible to every user ("Choosing a value", quality-model §3.1). Removes the file-absent Medium default and the unlisted-conservative-High default for this repo: every touched path is explicitly Low, never defaulted.
2. **`## Overrides` gains `change-risk.dataset-mirror-pairs`**: a change confined to a dataset source file and its guarded mirror counterpart counts as **one** module for the change-risk dimension, not two. It is a rule the classifying agent applies (`classify` resolves qualitatively, LLM-applied), not a config key read by code.

## Alternatives Considered

- **Override the file-absent/unlisted-service KB defaults directly ("absent ⇒ Low")**: rejected — no such key in the documented Overrides schema (only `change-risk.shared-paths`-style path lists and per-tier reviewer/SLA); the Criticality Table reaches the same outcome through a supported mechanism.
- **Change the KB default (quality-model.md)**: rejected — a reasonable baseline for a project that hasn't stated otherwise; a project-specific delta belongs in the adoption file (D21).
- **Do nothing (accept zero green)**: rejected — contradicts the declared risk tolerance; the signal degrades because of this repo's dual-tree distribution, not elevated risk.

## Consequences

- `risk:green` is reachable again for small, isolated, non-security-relevant, non-core-subdomain changes — the ceiling was never removed, only the artificial floor.
- Business impact, security relevance and coupling balance are untouched: a core/security-relevant/unbalanced change still resolves yellow/red on those dimensions.

## Adoption Impact

- `.pair/adoption/tech/risk-matrix.md`: `## Criticality Table` and `## Overrides` sections added (previously only `## Tag Projection`).
- No KB/dataset change — project-local adoption delta only (D21): adoption files override KB defaults, not the other way around.
