# Phase 6: Merge & Close — Detail

Disclosed from [SKILL.md](./SKILL.md) Phase 6 — only reached when the reviewer picked "Merge now" in Step 5.5, and only executed when the PR state synthesis says `ready-to-merge` (Step 6.0).

### Step 6.0: Merge Precondition — PR state must be `ready-to-merge` (BLOCKING)

The merge is permitted by the **synthesis**, not by the reviewer's enthusiasm — see [pr-states.md](../../../.pair/knowledge/guidelines/collaboration/project-management-tool/pr-states.md).

1. **Act**: Re-read the current signals (gates, verdict, `risk:*` tier, human approvals on the current head) and re-run the Step 5.4 synthesis — signals may have changed since the verdict was submitted (a new commit, a tier raise, a dismissed approval).
   For the explicit adopted waiver, re-run the read-only `pr-state.mjs synthesize` command documented in Step 5.3 on the current head and current base; a previous ready label is not evidence. Do not substitute a fake human approval or bypass a declared workflow approval. The host's protection and required checks remain authoritative.
2. **Check**: `merge_allowed <state>` (from [`pr-state.sh`](../../../.pair/knowledge/assets/pr-state.sh)).
3. **Verify**: State is `ready-to-merge` → continue to Step 6.1. Any other state → **HALT**, reporting the unmet condition (red gate, review not approved, or 🔴 without explicit human approval). Never bypass, dismiss, or re-run a required check to get a green merge button.

### Step 6.1: Read Merge Strategy

1. **Check**: Is merge strategy specified in [way-of-working.md](../../../.pair/adoption/tech/way-of-working.md)?
2. **Skip**: If not specified, default to `squash`.
3. **Act**: Read the adopted merge strategy (`squash`, `merge`, or `rebase`).
4. **Verify**: Strategy determined.

### Step 6.2: Prepare Merge Commit

1. **Act**: Draft the merge commit message following the [commit template](../../../.pair/knowledge/guidelines/collaboration/templates/commit-template.md) (resolve override-first — [template resolution](../../../.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/template-resolution.md)):

   ```text
   [#<story-id>] feat: <story description>

   - <summary of changes>
   - Tasks: T-1, T-2, ..., T-N

   Refs: #<story-id>
   ```

2. **Act** (BLOCKING): Present to reviewer for confirmation:

   > **Merge commit message:**
   >
   > ```text
   > [commit message]
   > ```
   >
   > Confirm or edit?

3. **Verify**: Reviewer confirms message.

### Step 6.3: Merge PR

The merge happens on the **code host**; the item writes in Step 6.4 happen on the **PM tool**. When `code-host` is absent (or names the PM tool) both are the same tool and the two steps are indistinguishable. See the [routing table](../../../.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/way-of-working-pm-resolution.md).

1. **Act**: Merge the PR on the code host using the adopted strategy (for GitHub, per [github-implementation.md](../../../.pair/knowledge/guidelines/collaboration/project-management-tool/github-implementation.md)):
   - MCP-first: use `merge_pull_request` with `merge_method` and `commit_title` + `commit_message`.
   - CLI fallback: `gh api -X PUT repos/{owner}/{repo}/pulls/<number>/merge -f merge_method=squash -f sha=<reviewed head sha> -f commit_title="<title>" -f commit_message="<body>"` (refused when the head moved).
2. **Verify**: PR merged and closed on the code host.

### Step 6.4: Update Story & Parent Cascade

This step produces the `Done` macrostate ([canonical-states.md](../../../.pair/knowledge/guidelines/collaboration/project-management-tool/canonical-states.md)), and it does so with **two distinct writes per item**: the issue is closed, **and** the board state field is written. **Closing the issue does not move the board column** — on an explicit-membership tool the item keeps whatever column it had, so a story reported Done off the back of the close alone sits in `In Progress` on the board.

The state write goes **directly to the board field** — never through the item writer's write mode, which is a full-body overwrite and would replace the story's AC/DoD/task breakdown for a state-only change. It follows the order the item writer states once and this step applies unchanged — **membership, then a read that confirms it, then the state field** (`/pair-capability-write-issue` Step 7b): a state field cannot be written on an item the tracked view does not hold, and the add that puts it there can exit 0 having done nothing. The invariant is applied **by reference**, never re-derived, and it governs the story **and each parent this run transitions**.

1. **Act**: Close the user story issue on the **PM tool** (an item write — never the code host; resolve the item id from the PR's `Refs: <issue-id>` cross-link when the tools are split). GitHub example:
   - MCP: `issue_write` with `method = update`, `state = closed`, `state_reason = completed`.
   - CLI: `gh api -X PATCH repos/{owner}/{repo}/issues/<story-number> -f state=closed -f state_reason=completed`.
2. **Act**: Write the story's board state to the state `## State Mapping` resolves for `Done`, under the order above, per the [implementation guide](../../../.pair/knowledge/guidelines/collaboration/project-management-tool/github-implementation.md) for the adopted tool. No tracked view is named, or the board has no state for `Done` ⇒ **no state field is written and it is reported as such** — never as a state that was written.
3. **Act**: Check parent epic — read sub-issues to determine if ALL stories are Done:
   - MCP: `issue_read` with `method = get_sub_issues` on the epic.
   - If all sub-issues closed → close the epic with `state_reason = completed` **and** write its board state to `Done`, under the same order.
   - If not all closed → leave epic open, board state untouched.
4. **Act**: Check parent initiative — same cascade logic, same two writes and the same order when it transitions.
5. **Verify**: A **read** of the story — and of **each parent this run transitioned** — shows it closed and its board state `Done` (or the documented no-`Done`-state outcome above). Report **what the read observed**, never what the calls returned: nobody re-runs the merge phase, so a state this step reports without reading is terminal.

### Step 6.5: Branch Cleanup

1. **Check**: Inspect local registrations with `pair-cli run --worktree-inventory` (read-only). Resolve the exact merged PR head and integrated merge commit, not Git ancestor reachability alone (squash).
2. **Act**: Resume the original saved workflow's incomplete post-merge closure. The shared `closeStory` path uses the canonical per-card root, checks Git common-dir/branch/head ownership, run locks, process use, tracked/untracked, hidden index flags, filtered and ignored work, and uses targeted non-forced removal. A missing/prunable registration is removed only individually when the same proof applies. Keep all other registrations, review trees, foreign paths and run evidence. Pair coordinates cooperating runs through locks but cannot atomically exclude every external filesystem writer; do not edit the target outside Pair during closure.
3. **Act**: The closure path deletes the exact verified remote feature branch with a Git expected-head lease and the normal pre-push gate; an unconditional ref delete is not a substitute. Both fetch and push destinations must match the authoritative PR repository. Local ref deletion is conditional on the verified head and no registered checkout. Remove the story checkpoint only after branch cleanup succeeds.
4. **Verify**: Branch and eligible local registration removed; checkpoint retired. If the proof or process probe is unavailable, report unfinished closure and retain evidence; never force-remove a worktree, sweep based on age, or infer permission to clean another host.

### Step 6.6: Post-Merge Manual Test Validation (Optional)

1. **Check**: Does the project have a manual test suite (`qa/` directory)?
2. **Skip**: If there is no suite, log the skip. Otherwise resolve `review.execute-manual-tests` using [provider invocation](../../../.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/capability-provider-invocation.md). If its default is absent, log that manual validation was skipped.
3. **Act**: Invoke the validated provider with `$scope = all`, `$priority = P0` (blockers only for fast validation). Validate its suite report before applying the existing checks.
4. **Verify**: If PASS → note in review output. If FAIL → do NOT revert the merge. Instead:
   - Create a GitHub issue for each Critical/Major failure.
   - Append manual test results as addendum to the review report (PR comment).
   - Warn: "Post-merge manual tests found failures. Issues created."

## Output Format (merge)

```text
STORY DONE:
├── Story:        [#ID: Title]
├── PR:           [#PR-number — merged]
├── PR state:     [ready-to-merge — synthesis verified at Step 6.0]
├── Merge:        [squash | merge | rebase]
├── Story:        [Done — confirmed by read | closed; no Done state on this board]
├── Epic:         [#ID — Done, confirmed by read | In Progress (X/Y stories done)]
├── Initiative:   [#ID — Done, confirmed by read | In Progress (X/Y epics done)]
└── Manual Tests: [PASS | FAIL — N issues created | SKIPPED — no suite]
```
