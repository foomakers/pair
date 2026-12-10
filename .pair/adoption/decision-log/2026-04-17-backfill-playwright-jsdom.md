# Decision: Backfill Playwright and jsdom in tech-stack.md Testing section

## Date

2026-04-17

## Status

Active

## Category

Testing Strategy Decision (non-architectural)

## Context

Of 4 unlisted dependencies, [2026-04-17-backfill-dotenv-markdownlint.md](./2026-04-17-backfill-dotenv-markdownlint.md) resolved dotenv, markdownlint-cli. The rest belong to the Testing section (owned by `/pair-capability-assess-testing`):

- `@playwright/test ^1.50.0` — E2E tests in `apps/website/e2e/*.test.ts`
- `@playwright/experimental-ct-react ^1.50.0` — component tests in `packages/brand/src/**/*.ct.test.tsx`
- `jsdom 25.0.1` — DOM environment for vitest unit tests (`apps/website/vitest.config.ts`, `packages/brand/vitest.config.ts`)

Gap was documentation only.

## Decision

Add to the Testing section of `adoption/tech/tech-stack.md`:

- `jsdom v25.0.1` — DOM environment for vitest unit tests in React/UI workspaces
- `@playwright/test ^1.50.0` — E2E tests
- `@playwright/experimental-ct-react ^1.50.0` — component tests

Closes the dangling `@axe-core/playwright v4.11.1` reference (Playwright was undocumented).

## Alternatives Considered

- **Remove Playwright + jsdom from catalog**: Rejected: Playwright E2E is a required quality gate (`way-of-working.md`); jsdom is required by vitest in `apps/website/`, `packages/brand/`.
- **Defer indefinitely**: Rejected: re-flagged on every review.
- **Merge with dotenv/markdownlint ADL**: Rejected: section ownership (`assess-stack` vs `assess-testing`).

## Consequences

- `/pair-capability-verify-adoption` should report all 4 non-conformities resolved.
- Future Playwright/jsdom version bumps go through `/pair-capability-assess-testing` per version tracking policy.

## Adoption Impact

- `adoption/tech/tech-stack.md` Testing section: 3 entries added (jsdom, @playwright/test, @playwright/experimental-ct-react).
- No code changes.
