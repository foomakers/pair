---
name: pair-workflow-fix-tdd-validate
description: "Stage 2 of fix-tdd: runs each test prepared for the review findings against the unfixed head and requires it to fail. A test that passes returns failed with its id; not-testable findings are exempt and listed. Tests green at base fail the step so no fix runs. Never edits code or tests."
version: 0.1.0
author: Foomakers
---

# /pair-workflow-fix-tdd-validate — The Tests Must Fail Before Anything Is Fixed

Standalone: reads `.pair/working/fix-tdd-seal.json` and the handoff from `prepare`. Does not use any script from the retired delivery cycle. Writes nothing.

## Steps

1. **Read the seal.** Its keys are the test files to validate. An empty seal (`{}`) means no testable finding: return `ok` with the vacuous summary.
2. **Confirm the head.** `HEAD` must equal the test commit `T` from the `prepare` handoff (`HEAD^` is its base `B`). With no test commit, `HEAD` must equal `B`. Fail if the head differs or the worktree has production changes: the result would be meaningless.
3. **Run each test.** Run the test file that the seal lists, using the project's test command for that package.
4. **Judge each test.** A test that fails for the behaviour its finding names is validated. A test that passes is a `failed` finding with its id. A failure for an unrelated reason (import error, syntax error) is also `failed` with the id.
5. **Stop on green.** If every listed test passes, the step fails: nothing is broken at base, so no fix runs.

## Result

Return the standard step result. `summary`: one line with the count of validated tests. `reason` (when not `ok`): the failing test ids and why each passed or failed for the wrong reason. `handoff`: the validated test files and the not-testable findings carried from `prepare`, exempt from validation.

- `failed`: a test passed at base, or every test passed.
- `blocked`: the seal or a test command is unavailable.
