# Workflow step kinds

<!-- Generated from packages/workflows/src/kinds by `pnpm --filter @pair/workflows kinds:reference`. Do not edit by hand. -->

A step of a [workflow file](workflow-grammar.md) has a `kind`. The kind says which skill runs by default, what the step receives, which options it accepts under `with`, and what it must return.

Agent steps can select an [installed skill](workflow-grammar.md#use-an-external-skill) with `skill` and pass it text arguments with `args`. The selected skill returns the result required by the step kind.

The kinds below are the shipped ones. A project adds agent kinds as data files, described in [Project kinds](workflow-grammar.md#project-kinds).

## The result every step returns

The agent ends its turn with one JSON object in a fenced `json` block. Whatever the kind, it carries:

- `status`: `"ok" | "failed" | "blocked" | "needs-decision"`
- `summary`: `string` — One line: what the step did.
- `reason`: `string`, optional — Why, when the status is not `ok`.
- `handoff`: `string`, optional — Markdown for the next step, saved as `handoff.md` and truncated after 800 words.

An agent can return `ok` and the statuses listed for its kind below.
The `returns` contract describes when each non-success outcome applies. The workflow decides what happens next through [`escalate`](workflow-grammar.md#outcomes-and-escalation). The engine produces `exhausted` and `skipped`.

Agent processes launched by `pair-cli run` can set top-level `timeout-minutes` (a positive integer that overrides the run timeout) and `retries` (a nonnegative integer, default 0). Host-run kinds reject these keys. The session host warns before dispatch and executes its attempt once.

An invalid final result makes the step `failed` with reason `invalid-result` after retries are exhausted. Other process faults end a step that declares `retries` as `blocked` with reason `fault`. Without `retries`, those faults keep the existing `failed` / `no-result` route.

An input is satisfied by a launch argument (`--card`) or by an output of an earlier step with the same name.

## implement

- **Default skill**: `pair-process-implement`
- **Default interactive**: `false`
- **Default context**: `handoff`
- **Handoff**: `published-pr`
- **Inputs**
  - `card`: `string` — The card to implement.
- **Outputs**, required when `status` is `ok`
  - `branch`: `string matching ^[A-Za-z0-9][A-Za-z0-9._/-]*$` — The branch the work is on.
  - `pr`: `integer` — The number of the pull request.
  - `head`: `string matching ^[0-9a-f]{40}$` — The pushed head, a 40-hex sha.
- **Options** (`with`)
  - None.
- **Non-ok returns**
  - `failed`: Implementation or verification fails, including a red quality gate whose fix is outside the card.
  - `blocked`: A required fact, permission or resource is unavailable.
  - `needs-decision`: A decision the card does not record blocks every remaining task.

## review

- **Default skill**: `pair-process-review`
- **Default interactive**: `false`
- **Default context**: `fresh`
- **Inputs**
  - `card`: `string` — The card the pull request delivers.
  - `pr`: `integer` — The pull request to review.
  - `head`: `string` — The head to review.
  - `findings`: `array of any value` — Findings from the previous review.
- **Outputs**, required when `status` is `ok` or `failed`
  - `verdict`: `"approved" | "changes-requested"`
  - `reportPath`: `string` — Local report for this PR and reviewed head.
  - `reviewedHead`: `string matching ^[0-9a-f]{40}$` — The head the verdict is about, a 40-hex sha.
  - `findings`: `array of { id: string, severity: string, title: string, blocking: boolean, origin: "new" | "carried" }` — Every finding. The step is `failed` when at least one is blocking.
- **Rule**: The status is "failed", never "ok", when at least one finding is blocking or the verdict is "changes-requested".
- **Options** (`with`)
  - `publication`: `"always" | "first-and-approved" | "never"` — Publish every review, the first and approved reviews, or none. Default: always.
  - `blocking`: `"Critical" | "Major" | "Minor"` — The lowest severity that makes a finding blocking. Default: the review template's blocking floor.
  - `provider`: `string matching ^[a-z][a-z0-9-]*$` — Select a named capability provider map for review.
- **Non-ok returns**
  - `failed`: A finding is blocking, the verdict is changes-requested, or a required review check fails.
  - `blocked`: The pull request head moved during review or required review evidence is unavailable.
  - `needs-decision`: The verdict needs a decision only a person can take.

## fix

- **Default skill**: `pair-process-fix`
- **Default interactive**: `false`
- **Default context**: `handoff`
- **Inputs**
  - `card`: `string` — The card the pull request delivers.
  - `pr`: `integer` — The pull request to fix.
  - `head`: `string` — The current PR head to fix.
  - `reviewedHead`: `string` — The head the findings and report are about. Defaults to head.
  - `reportPath`: `string` — Local review report for the reviewed head.
  - `findings`: `array of object` — The review findings: `id`, `severity`, `title`, `blocking`.
- **Outputs**, required when `status` is `ok` or `failed`
  - `head`: `string matching ^[0-9a-f]{40}$` — The head after the push, or the input head when nothing changed.
  - `resolutions`: `array of { id: string, status: "resolved" | "not-resolved", reason: string }` — One per finding in scope.
  - `gateFailures`: `array of { gate: string, reason: string }`, optional — Failed gates reported when continuation is enabled.
- **Rule**: When a resolution is "not-resolved", choose "failed", "blocked" or "needs-decision" according to the reason.
- **Options** (`with`)
  - `severity`: `"Critical" | "Major" | "Minor"` — The lowest severity to fix. Default `Minor`, the review's blocking floor. Ignored when `findings` is given.
  - `findings`: `array of string` — Finding ids. When present only these are fixed.
  - `gates`: `array of string` — Keys of the Custom Gate Registry, run in order before the push. Absent or `[]` = none.
  - `continue-on-gate-failure`: `boolean` — Report failed gates and continue to the normal push. Default: false.
- **Non-ok returns**
  - `failed`: A technical finding remains unresolved, a required gate is red or the push fails.
  - `blocked`: A remaining finding requires a fact, permission or resource that is unavailable.
  - `needs-decision`: A remaining finding needs a human decision, such as when it contradicts an acceptance criterion of the card.

## generic

- **Default skill**: none: `skill` is required
- **Default interactive**: `false`
- **Default context**: `handoff`
- **Inputs**
  - Whatever the launch and the earlier steps produced.
- **Outputs**
  - `result`: `string`, optional
- **Options** (`with`)
  - A free object, passed to the skill as written.
- **Non-ok returns**
  - `failed`: The named skill reports unsuccessful work.
  - `blocked`: The named skill lacks a fact, permission or resource it needs.
  - `needs-decision`: The named skill needs a human to make a choice.

## gate

- **Default skill**: none: the host runs it, no agent
- **Default interactive**: `false`
- **Inputs**
  - `card`: `string` — The card.
  - `pr`: `integer` — The pull request, for the checks that read it.
  - `head`: `string` — The head the earlier steps produced.
  - `reviewedHead`: `string` — The head verified by the review step.
- **Outputs**
  - `result`: `"update-required" | "current"`, optional — Whether repository policy requires updating the base.
  - `gatedHead`: `string matching ^[0-9a-f]{40}$`, optional — Head verified by a passing head-unchanged check, when present.
- **Options** (`with`)
  - `gates`: `array of string` — Entries run in the card worktree, in order: a key of the Custom Gate Registry, `target:<name>` (the registry rows of that target) or `command:<shell line>`.
  - `checks`: `array of "ci-green" | "head-unchanged" | "review-approved" | "prerequisites-done" | "base-current"` — Ready-made checks: ci-green, head-unchanged, review-approved, prerequisites-done, base-current.
  - `timeout-minutes`: `integer` — How long `ci-green` waits. Default 30.
  - `command-timeout-minutes`: `integer` — How long each gate command may run (1–120 minutes). Falls back to `PAIR_GATE_TIMEOUT_MS`, then 10 minutes.
- **Non-ok returns**
  - None.

## approval

- **Default skill**: none: the host runs it, no agent
- **Default interactive**: `false`
- **Inputs**
  - `card`: `string` — The card.
  - `reviewedHead`: `string` — The head verified by a preceding review.
  - `gatedHead`: `string` — The head verified by a preceding gate.
  - `pr`: `integer` — The pull request, whose native reviews count.
- **Outputs**
  - `approvedBy`: `string`, optional — The login that approved.
  - `approvedHead`: `string matching ^[0-9a-f]{40}$`, optional — The head that was approved.
  - `approvedPr`: `integer`, optional — The PR that was approved.
- **Options** (`with`)
  - `question`: `string` — What is asked of the approver.
- **Non-ok returns**
  - `failed`: An authorized login rejects the request.
  - `needs-decision`: An authorized login has yet to approve or reject.

## merge

- **Default skill**: none: the host runs it, no agent
- **Default interactive**: `false`
- **Inputs**
  - `card`: `string` — The card, closed after the merge.
  - `pr`: `integer` — The pull request to merge.
  - `head`: `string` — The head the PR must still have.
  - `reviewedHead`: `string` — The head verified by the review step.
  - `gatedHead`: `string` — The head that passed the gate.
  - `approvedHead`: `string` — The head authorized by the approval step.
  - `approvedPr`: `integer` — The PR authorized by the approval step.
  - `approvedBy`: `string` — The authorized approver.
- **Outputs**, required when `status` is `ok`
  - `merged`: `boolean` — Whether the PR is merged.
  - `mergeCommit`: `string` — The merge commit sha.
- **Options** (`with`)
  - `method`: `"squash" | "merge" | "rebase"` — Merge method. Default `squash`.
- **Non-ok returns**
  - None.

## labels

- **Default skill**: none: the host runs it, no agent
- **Default interactive**: `false`
- **Inputs**
  - `card`: `string` — The workflow card.
  - `pr`: `integer` — The PR whose labels change when target is pr.
- **Outputs**, required when `status` is `ok`
  - `added`: `array of string` — The labels the step added.
  - `removed`: `array of string` — The labels the step removed.
- **Options** (`with`)
  - `target`: `string` — Label destination: card (default), pr, or a declared input holding either.
  - `add`: `array of string` — Labels to add.
  - `remove`: `array of string` — Labels to remove.
  - `replace`: `object` — Prefix to labels: every label starting `<prefix>:` is removed, the listed ones (each starting with it) are added.
- **Non-ok returns**
  - None.

## refine-story

- **Default skill**: `pair-process-refine-story`
- **Default interactive**: `false`
- **Default context**: `handoff`
- **Inputs**
  - `card`: `string` — The card to prepare.
- **Outputs**, required when `status` is `ok`
  - `boardStatus`: `string` — The current literal board status read from the card before the host transitions it.
  - `openQuestions`: `array of string`
- **Options** (`with`)
  - `mode`: `"interactive" | "autonomous"`
- **Non-ok returns**
  - `needs-decision`: A question requires a product decision.

## plan-tasks

- **Default skill**: `pair-process-plan-tasks`
- **Default interactive**: `false`
- **Default context**: `handoff`
- **Inputs**
  - `card`: `string` — The card to prepare.
- **Outputs**, required when `status` is `ok`
  - `boardStatus`: `string` — The current literal board status read from the card before the host transitions it.
  - `tasks`: `integer`
- **Options** (`with`)
  - None.
- **Non-ok returns**
  - `needs-decision`: The task breakdown needs a product decision.

## classify

- **Default skill**: none: `skill` is required
- **Default interactive**: `false`
- **Default context**: `handoff`
- **Inputs**
  - `card`: `string` — The card to classify.
  - `pr`: `integer` — The pull request to classify.
  - `head`: `string` — The pull request head to classify.
- **Outputs**
  - The fields the step declares under `outputs`, stored under the step id.
- **Options** (`with`)
  - None.
- **Non-ok returns**
  - `failed`: The classifier reports unsuccessful work.
  - `blocked`: A required fact, permission or resource is unavailable.

## brainstorm

- **Default skill**: `pair-process-brainstorm`
- **Default interactive**: `true`
- **Default context**: `handoff`
- **Inputs**
  - `card`: `string` — The root card for discovery.
- **Outputs**, required when `status` is `ok`
  - `cards`: `array of string`
- **Options** (`with`)
  - None.
- **Non-ok returns**
  - `failed`: Brainstorming fails.
  - `blocked`: A required fact, permission or resource is unavailable.
  - `needs-decision`: A product decision is needed.
