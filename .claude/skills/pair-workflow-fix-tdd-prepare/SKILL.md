---
name: pair-workflow-fix-tdd-prepare
description: "Stage 1 of fix-tdd: writes one failing regression test per behavioural review finding, tests only, commits them, and records the seal (sha256 of each test file) at .pair/working/fix-tdd-seal.json. Findings with no executable behaviour (documentation, wording) are listed not-testable and get no test. Never edits production code. Fails when the test commit is not one tests-only commit above the recorded base."
version: 0.1.0
author: Foomakers
---

# /pair-workflow-fix-tdd-prepare — Tests First, Sealed Before the Fix

Standalone: reads only the review findings in scope, the card worktree and the project's adoption files. Does not use any script from the retired delivery cycle.

## Input

- The review findings in scope (from the workflow handoff).
- The card worktree at its head.

## Steps

1. **Record the base.** Note `B = git rev-parse HEAD`.
2. **Classify each finding.** Behavioural (an observable wrong result, crash or missing behaviour the code can be tested for) or not-testable (documentation, wording, naming, comments). Not-testable findings get no test and are listed by id.
3. **Write one failing test per behavioural finding.** Put it beside the module it exercises, following the project's testing guideline. Test the public behaviour the finding describes. Derive the expected value from the finding, never from running the code.
4. **Prove the failure.** Run each new test and confirm it fails for the reason the finding names. A test that already passes is not a regression test: rewrite it or list the finding as not-testable with the reason.
5. **Touch tests only.** Stage and commit test files only, with the project's commit template, as one commit `T`.
6. **Write the seal.** For each test file you committed, compute its sha256 and write `.pair/working/fix-tdd-seal.json` as a JSON object `{ "<path>": "<sha256 hex>" }`. With no testable finding, write `{}`. Do not commit the seal.
7. **Verify the head.** After the commit, `HEAD^` must equal `B` and `B..HEAD` must touch test files only. Otherwise the step fails: the run resumes from `prepare`. With no test written there is no commit and `HEAD` must equal `B`.

## Result

Return the standard step result. `summary`: one line with the count of tests written and not-testable findings. `handoff`: base `B`, test commit `T` (none when vacuous), the test files, their finding ids, and the not-testable finding ids with reasons.

- `failed`: a test cannot be written or run, or the head moved.
- `blocked`: a required fact or permission is missing.
- `needs-decision`: a finding needs a product decision before it can be tested.
