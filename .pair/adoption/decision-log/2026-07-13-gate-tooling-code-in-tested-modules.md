# Decision: Gate/tooling code lives in tested modules; scripts are thin entrypoints, never unit-tested

## Date

2026-07-13

## Status

Active

## Category

Convention Adoption

## Context

Quality gates started as `scripts/` with inline logic, tested by sibling vitest tests reaching into the script. `scripts/docs-staleness-check.js` held the docs-integrity logic and its test (`apps/website/lib/docs-staleness-check.test.ts`) black-box **spawned the script** via `spawnSync` against fixture trees: an opaque process, not importable logic. Already corrected once for the skills-conformance gate (#313/#324).

Complements [2026-07-08-test-file-colocation-multi-module.md](./2026-07-08-test-file-colocation-multi-module.md) (where a test file sits); this ADL owns what is a module vs a script and how scripts are verified.

Owner rule: "tested functionality lives in production code and is tested there; do NOT unit-test scripts"; to verify a script/CLI, "use a smoke test, not a unit test."

## Decision

**Functionality worth testing lives in a production module** — an importable module in the package that owns the concern, unit-tested white-box (tests import the module's exported functions and assert on them directly).

**Scripts/CLIs are thin entrypoints** that call those modules. A repo-root gate delegates to the owning package rather than holding logic itself:

```json
"docs:staleness": "pnpm --filter @pair/website docs:staleness"
```

and the package script runs the module through a TS runner (`ts-node`/`tsx`) behind a main-guard, e.g. `"docs:staleness": "tsx lib/docs-staleness-check.ts"`.

**Scripts are never unit-tested.** No importing a script's functions into a test, and no black-box `spawnSync`/`exec` of a script inside a vitest unit test. Unit tests target the module's exported logic. When script/CLI-level (end-to-end) verification is wanted, it uses the **smoke-test suite** (`scripts/smoke-tests/`, `pnpm smoke-tests`), not vitest.

> **Bounded exception, added 2026-09-01 (#419)** — a *thin script whose behaviour IS the deliverable* (no logic to extract; `run-format.sh`, `regenerate-mirrors.sh`) may be black-box executed from vitest against a **throwaway fixture**, asserting observable behaviour only. Conditions, rationale and why the smoke suite is not the right home for those cases: [2026-09-01-publish-pr-realigns-mirrors-before-the-gate.md](./2026-09-01-publish-pr-realigns-mirrors-before-the-gate.md), Decision. Everything above stands for every script that does hold logic — the fix there is still "extract to a module + white-box test".

## Alternatives Considered

- **Keep logic in the script, test it via `spawnSync`/`exec`**: Rejected: tests an opaque process, slow, fixture scaffolding, logic un-importable.
- **Keep logic in the script, `require()`/`import` its functions into a unit test**: Rejected: `scripts/` becomes a source tree with orphan tests, contradicting package ownership and the co-location ADL.
- **Move logic to a module but skip a runnable CLI (call only from tests/CI code)**: Rejected: the gate must stay runnable locally and in CI as one command.

## Consequences

- Quality/integrity gates are authored as owning-package modules with white-box unit tests; the repo-root gate script becomes a one-line delegation (`pnpm --filter <pkg> <gate>`), and CI's step is unchanged because it already calls the root script.
- Reviewers can reject a gate with logic in `scripts/` or tests that spawn a script; fix: extract to a module + white-box test, delegate the script.
- Script/CLI end-to-end coverage, when needed, is added to `scripts/smoke-tests/` (surfaced as gate `pnpm smoke-tests`), keeping vitest free of script spawning.
- Applied on landing: docs-staleness → `apps/website/lib/docs-staleness-check.ts` + white-box test, `scripts/docs-staleness-check.js` deleted, root gate delegates (PR #315). Prior: skills-conformance → module in `packages/knowledge-hub/src/tools/` + sibling test (#313/#324).

## Adoption Impact

- [way-of-working.md](../tech/way-of-working.md): Quality Gates section gains a short "Gate & tooling code" bullet pointing to this ADL (surfacing).
- No dataset mirror (decision-log ADLs are adoption-only).
