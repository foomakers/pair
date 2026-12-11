# Decision: Test co-location for multi-module tests — root-of-call-chain, not a standalone file

## Date

2026-07-08

## Status

Active (amended 2026-12-01 — real-boundary tests live in `*.integration.test.ts`, by [2026-12-01-cli-test-lanes-and-unit-isolation.md](2026-12-01-cli-test-lanes-and-unit-isolation.md))

## Category

Convention Adoption

## Context

The co-location rule (`file-structure.md`: "Always co-locate test files with implementation") only covers 1:1 (one module, one sibling test file). No guidance for a test exercising several modules (found in #238: `apps/pair-cli/src/commands/update/idempotent-skill-registry.test.ts` tested `handleUpdateCommand` and `handleInstallCommand` from a standalone file matching neither).

## Decision

A test spanning multiple modules goes in the test file co-located with the *root* module of the call chain it verifies (the module whose exported entry point the test asserts on, even if it drives other modules as setup). No standalone integration-test file for the combination. Applied: `idempotent-skill-registry.test.ts` cases moved into `update/handler.test.ts` (root `handleUpdateCommand`) and `install/handler.test.ts` (root `handleInstallCommand`); standalone file deleted.

Exceptions (distinct pre-existing categories):

- Content/asset-validation tests are named after the asset they validate (e.g. `agents-md.test.ts`; no single source module).
- **e2e tests: one file per application entry point** (e.g. `cli.e2e.test.ts`), holding only genuine cross-module flows (real hand-off of state between independently invoked commands, e.g. install → update → update-link). Single-module tests wearing e2e clothing belong in that module's own test file. Splitting an e2e file is valid only when production code was refactored into isolated modules and the tests became true unit tests. (A three-checkable-criteria exemption was tried in #311 and dropped: a per-test classification of the 7-file `apps/pair-cli` e2e split found 1 of 51 tests genuinely e2e.)
- Real-boundary tests (process, disk, Git) are not folded into module test files; they live in `*.integration.test.ts` next to the owner and run in the integration lane ([2026-12-01-cli-test-lanes-and-unit-isolation.md](2026-12-01-cli-test-lanes-and-unit-isolation.md)).

## Alternatives Considered

- **Keep standalone integration-test files, named after the scenario**: Rejected: parallel file tree that drifts from sibling `handler.test.ts` and breaks "one root module → one test file" discoverability.
- **One `integration.test.ts` per command directory**: Rejected: second file per directory, no clearer ownership than `handler.test.ts`.

## Consequences

- Integration-style tests (here and in adopting projects) have an unambiguous placement rule.

## Adoption Impact

- `packages/knowledge-hub/dataset/.pair/knowledge/guidelines/code-design/code-organization/file-structure.md` (+ root mirror `.pair/knowledge/guidelines/code-design/code-organization/file-structure.md`): Co-location Rules state the multi-module rule, the content/asset exception and the one-e2e-file-per-entry-point rule with its "genuine cross-module hand-off" test.
- `apps/pair-cli/src/commands/update/idempotent-skill-registry.test.ts` and the 7 split `cli-*.e2e.test.ts` files (+ `test-utils/cli-e2e-helpers.ts`) deleted; consolidated into `apps/pair-cli/src/cli.e2e.test.ts` (1 genuine cross-command test), genuine gaps moved into `commands/{install,update,kb-validate}/handler.test.ts` and `registry/validation.test.ts`.
