# Decision: Risk-tier reduction of pre-merge checks is opt-in; the default is the full check suite on every PR

## Date

2026-07-20

## Status

Active

## Category

Policy Adoption

## Context

Story #258 shipped a tier-aware pre-merge pipeline: `/pair-capability-setup-gates` generated CI that read the PR's `risk:*` tag and ran *fewer* checks on lower-risk PRs (🟢 skipped unit/integration/E2E), as the **default**. Judged unsafe: pre-#258 behavior was the full suite on every PR; silently reducing coverage trades verification for speed unasked. Reduction is an optimization to opt into.

## Decision

Risk-tier reduction of pre-merge checks is an **opt-in optimization, not the default**.

- **Default (`Pre-merge tiering: disabled`, or the flag absent)**: `/pair-capability-setup-gates` generates a **full-suite** pre-merge pipeline — every PR runs base (install + lint + type + build), unit, integration/E2E, and coverage, plus the unconditional secret-scan.
- **Opt-in (`Pre-merge tiering: enabled`)**: only when a project sets this flag in `way-of-working.md` does the skill generate the tier-aware pipeline (per `tier-aware-pipeline.md`), which *reduces* checks on lower-risk PRs.
- **Selector mechanism**: a guided-setup question (default **No**, per the guided/quick setup convention, #276) records the choice as the `Pre-merge tiering` adoption flag. Quick setup / non-interactive / CI ⇒ No (full suite), never prompted.
- The tier-aware invariants remain unchanged **when enabled**: tags-only resolution (D18), fail-safe 🔴 for untagged/malformed, `require_suite` explicit failure on a missing suite, secret-scan unconditional at every tier, no classification criteria in the generated config.

## Alternatives Considered

- **Tier-aware as the default (as first shipped in #258)**: Rejected: silently narrows verification.
- **Tier-aware always on, no full-suite option**: Rejected: removes the uniform-coverage baseline some projects want.
- **A separate skill / flag file rather than a way-of-working entry**: Rejected: the flag lives in `way-of-working.md` with the hook-manager and scanner overrides.

## Consequences

- `/pair-capability-setup-gates` defaults to the full-suite pipeline; it emits the tier-aware pipeline only on explicit opt-in.
- `tier-aware-pipeline.md` is framed as an opt-in optimization; without the flag the document does not describe what gets generated.
- The `tier-aware-gate.sh` smoke test continues to verify tier-aware behavior *when enabled*, and additionally locks the opt-in/default-full framing in both the guideline and the skill.
- Existing projects that already adopted tier-aware under #258 keep it only if they set `Pre-merge tiering: enabled`; otherwise a re-run of the skill reverts them to the full suite.

## Adoption Impact

- [way-of-working.md](../tech/way-of-working.md): Quality Gates section gains a `Pre-merge tiering` flag (default `disabled`), mirrored in the dataset adoption template.
- `/pair-capability-setup-gates` SKILL.md (dataset + `.claude/` mirror) and `tier-aware-pipeline.md` (dataset + root mirror) updated to make full-suite the default and tiering the explicit opt-in.
- No dataset copy (decision-log ADLs are adoption-only).
