# Decision: Test file naming convention

## Date

2026-12-02

## Status

Active

## Category

Testing Convention

## Context

[#770](https://github.com/foomakers/pair/issues/770) reorganizes test files. Names mixed stories, scenarios and slices of one module, so a reader could not tell what a file tests or at which level.

## Decision

A test file is named after what it tests: `<name>.<class>.test.<ext>`.

- `<file>.test.ts`: unit test of the sibling source `<file>.ts`. No class.
- `index.test.ts`: logic of `index.ts` only. Single-file modules use it too.
- `<module>.test.ts` (`<module>` is the directory name): component test of a multi-file module. Index-logic tests found there move to `index.test.ts`.
- Classes allowed: `.integration`, `.e2e`, `.ct` (Playwright component test). Nothing else (no `.win32`, `.a11y`, `.acceptance`).
- Slices of one source or module merge into one file per class and runner. A feature that deserves its own file splits the source file first.
- Checks of external artifacts (workflows, docs, shipped dataset, build output) live in a `contracts/` folder of the workspace that tests them.
- Skill conformance tests are exempt until [#792](https://github.com/foomakers/pair/issues/792) replaces them.

Enforced by the Oxlint rule `pair-test/file-name` (`tools/oxlint-config/test-naming-plugin.mjs`) in each workspace lint, and by `pnpm test-names:check` over every tracked test file in the quality gate. The baseline file is empty; a new violation fails the gate.

## Alternatives Considered

- Name by story or scenario: ties files to a tracker, hides the tested unit.
- Keep platform suffixes (`.win32`): a file-level `vi.mock` forced a file per platform; `vi.doMock` inside a describe removes the need.

## Consequences

Test location tells what is covered. Lane selection by suffix is unchanged. Contract checks are easy to find and to exclude from unit work.
