# Decision: Backfill dotenv and markdownlint-cli in tech-stack.md

## Date

2026-04-17

## Status

Active

## Category

Tech Stack Decision (non-architectural)

## Context

`/pair-capability-verify-adoption` detected 4 dependencies declared in `pnpm-workspace.yaml` catalog but not listed in `adoption/tech/tech-stack.md`:

- `dotenv 17.2.1` — used in `apps/pair-cli/` and `scripts/workflows/release/package-manual.sh`
- `markdownlint-cli 0.47.0` — wired into `pnpm quality-gate` via `mdlint:check` / `mdlint:fix`
- `@playwright/test`, `@playwright/experimental-ct-react`, `jsdom` — Testing section (owned by `/pair-capability-assess-testing`)

Adoption gaps, not functional violations: all in active use.

## Decision

Backfill `dotenv 17.2.1` ("Runtime & CLI tooling") and `markdownlint-cli 0.47.0` ("Linting & formatting") into `adoption/tech/tech-stack.md` (`/pair-capability-assess-stack` ownership).

Playwright and jsdom deferred to `/pair-capability-assess-testing` (Testing section ownership).

## Alternatives Considered

- **Write all 4 entries from assess-stack**: Rejected: violates section ownership.
- **Reject the unlisted deps and remove them from catalog**: Rejected: all 4 in use; removal breaks CLI, release scripts, quality gate, tests.
- **Leave adoption file drifted**: Rejected: flagged on every review.

## Consequences

- `adoption/tech/tech-stack.md` now lists `dotenv` and `markdownlint-cli` with versions.
- Playwright + jsdom stay open gaps (2 residual `/pair-capability-verify-adoption` findings) until `/pair-capability-assess-testing` runs.

## Adoption Impact

- `adoption/tech/tech-stack.md`: 2 entries added (dotenv under Runtime & CLI tooling, markdownlint-cli under Linting & formatting).
- No code, package.json or catalog changes.
