# Decision: cross-cutting monorepo-tooling gotchas live centrally in `DEVELOPMENT.md`, not per-package README

## Date

2026-07-18

## Status

Active

## Category

Convention Adoption

## Context

PR #344 documented, only in `packages/knowledge-hub/README.md`, that `pnpm --filter @pair/knowledge-hub test` fails to resolve the `@pair/content-ops` workspace import on a fresh checkout/worktree: `pnpm --filter` runs a package's script directly, bypassing turbo's `dependsOn` graph (root `pnpm build`/`pnpm test` go through turbo). `apps/pair-cli` has the same exposure (`@pair/content-ops` workspace:* imported across 30+ production `src/` files) but its README did not mention it. No convention existed for whether such generic notes belong per-package or centrally.

## Decision

Cross-cutting monorepo-tooling gotchas — friction that stems from a generic characteristic of the build/tooling setup (e.g. `pnpm --filter` bypassing turbo's `dependsOn` graph) rather than from a specific package's own logic — are documented once, centrally, in `DEVELOPMENT.md`'s existing `## Turbo Caching` section. Each affected package's README carries only a short pointer (symptom + one-line fix command + link to `DEVELOPMENT.md`), not a full re-derivation of the explanation.

Rationale: the cause is a property of any workspace package depending on another with a build step; per-package notes get rediscovered and drift (as `pair-cli` showed). One canonical explanation plus N one-line pointers.

## Alternatives Considered

- **Per-package README only (status quo)**: Rejected: repeated rediscovery, no single place to update.
- **A new dedicated troubleshooting doc**: Rejected: `DEVELOPMENT.md` `Turbo Caching` is the natural home.

## Consequences

- `DEVELOPMENT.md`'s `Turbo Caching` section is now the canonical explanation of the `pnpm --filter`-bypasses-turbo-`dependsOn` gotcha; `packages/knowledge-hub/README.md` and `apps/pair-cli/README.md` carry a short pointer + fix command.
- A future package gaining such a `dependsOn` dependency gets a one-line pointer in its README; `DEVELOPMENT.md` is updated if the affected-package list changes.
- This convention applies only to *generic* tooling/monorepo friction, not package-specific behavior — package-specific quirks stay in that package's README.

## Adoption Impact

- `.pair/adoption/tech/way-of-working.md`: Quality Gates bullet records this convention and points to this ADL. No other adoption change.
