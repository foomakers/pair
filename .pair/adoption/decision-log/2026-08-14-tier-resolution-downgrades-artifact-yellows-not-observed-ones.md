# Decision: tier resolution downgrades a would-be-yellow to green when the only yellows are default-artifact dimensions, never when they're observed-in-diff dimensions

## Date

2026-08-14

## Status

Active

## Category

Adoption Delta

## Context

Follow-up to `2026-08-14-risk-matrix-overrides-close-the-zero-green-gap.md` (Criticality Table + `change-risk.dataset-mirror-pairs` override): even after that fix no story resolved `risk:green` in practice — 24 of the 28 open stories were yellow on Service-criticality and/or Business-impact only — because the plain `max` rule (quality-model §3.2) treats a yellow the same regardless of *why* it's yellow.

The distinction: Change-risk, Security-relevance and Coupling-balance yellows reflect something the classifier observed in *this* diff (shared code touched, a new dependency, an unbalanced integration); Service/domain-criticality and Business-impact yellows are, on this repo, frequently an artifact of coarse KB defaults / subdomain granularity (what the Criticality Table and the `Development Tooling Standards` Generic subdomain exist to correct) — not a judgment about the diff.

## Decision

**`tech/risk-matrix.md` Overrides gains `tier-resolution.default-artifact-downgrade`**: a diff with zero red dimensions resolves overall tier to green if every present yellow is Service/domain-criticality and/or Business-impact — never Change/diff-risk, Security-relevance, or Coupling-balance, which stay pure weakest-link regardless of how many other dimensions are green. A red on any dimension is unaffected (this override only ever raises a would-be-yellow, never lowers a red).

## Alternatives Considered

- **Majority-vote (no red, more green than yellow ⇒ green)**: rejected — treats the 5 dimensions as interchangeable votes; one observed-in-diff yellow (e.g. Security relevance — "new external dependency") could be voted away by unrelated green dimensions.
- **Security-only carve-out**: rejected — Change-risk and Coupling-balance yellows are equally "observed, not artifact"; singling out security was arbitrary.
- **Do nothing further**: rejected — keeps `risk:green` structurally unreachable for the common, purely artifact-driven case.

## Consequences

- A story/PR whose only yellows are Service-criticality/Business-impact resolves green — the common case for small, non-security, non-shared-code, non-architecturally-relevant changes.
- Existing open stories' classification matrices predate this change and the Criticality Table fix; stale until next touched by refinement/review.

## Adoption Impact

- `.pair/adoption/tech/risk-matrix.md`: `## Overrides` gains `tier-resolution.default-artifact-downgrade`.
- No KB/dataset change — project-local adoption delta only (D21).
