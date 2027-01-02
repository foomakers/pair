# GitHub Projects - Complete Implementation Guide

_Comprehensive setup and usage guide for GitHub Projects integration with pair_

Complete guide for implementing GitHub Projects as your project management tool, including MCP integration, automation setup, workflow configuration, and cross-topic integration with other collaboration areas.

## Quick Setup

### Prerequisites

- GitHub account with repository access
- MCP GitHub Server for AI-assisted management
- Basic Git/GitHub knowledge

### Essential Setup Steps

1. **MCP GitHub Server Installation**

```bash
# Install via npm
npm install -g @github/github-mcp-server
```

1. **Authentication Setup**

- Configure MCP client for GitHub access
- Verify connection through pair assistant

1. **Basic Project Structure**

- Create GitHub Project board
- Configure custom fields (Priority, Type, Status)
- Set up automation rules

## GitHub Tool Usage Across Topics

### Issue Management

#### → See [../issue-management/](../issue-management/README.md)

- GitHub Issues setup and configuration
- Label management and templates
- Issue workflow automation
- Integration with project boards

**Creating an issue?** The create recipe — assignee **and** project membership, which are two independent writes — lives in [Item Visibility: Membership and Assignee](#item-visibility-membership-and-assignee) further down this file. It sits next to the board-status mechanics it depends on rather than here.

### Project Tracking

#### → See [../project-tracking/](../project-tracking/README.md)

- GitHub Projects board configuration
- Custom fields setup (Priority, Type, Status)
- Progress tracking and reporting
- Hierarchical item management (Initiative → Epic → Story → Task)

### Automation

#### → See [../automation/](../automation/README.md)

- GitHub Actions workflows
- MCP integration for AI-assisted management
- Status synchronization rules
- Automated project board updates

### Board Management

#### → See [.pair/knowledge/guidelines/collaboration/project-tracking/README.md](../project-tracking/README.md)

- Board layout and column configuration
- Workflow optimization
- Team productivity patterns
- Board performance monitoring

### Communication

#### → See [.pair/knowledge/guidelines/collaboration/team/README.md](../team/README.md)

- Pull request workflows and reviews
- GitHub Discussions integration
- Notification management
- Team collaboration patterns

### Estimation Integration

#### → See [../estimation/](../estimation/README.md)

- GitHub-compatible estimation approaches
- Story point tracking in custom fields
- Velocity calculation and forecasting
- Integration with planning tools

### Methodology Integration

#### → See [../methodology/](../methodology/README.md)

- Scrum integration with GitHub Projects
- Kanban workflow implementation
- Sprint planning and tracking
- Retrospective action items management
- Custom fields setup (Priority, Type, Status)
- Progress tracking and reporting
- Hierarchical item management (Initiative → Epic → Story → Task)

### Automation

#### → See [.pair/knowledge/guidelines/collaboration/automation/github-automation.md](../automation/github-automation.md)

- GitHub Actions workflows
- MCP integration for AI-assisted management
- Status synchronization rules
- Automated project board updates

### Board Management

#### → See [board-management.md](../project-tracking/README.md)

- Board layout and column configuration
- Workflow optimization
- Team productivity patterns
- Board performance monitoring

### Communication

#### → See [../communication-protocols/](../team/README.md)

- Pull request workflows and reviews
- GitHub Discussions integration
- Notification management
- Team collaboration patterns

### Estimation Integration

#### → See [../estimation/](../estimation/README.md)

- GitHub-compatible estimation approaches
- Story point tracking in custom fields
- Velocity calculation and forecasting
- Integration with planning tools

## GitHub Projects Configuration

### Recommended Board Setup

#### Status Columns:

- 📋 Todo - Items not yet started
- 🔍 Refined - User stories ready for development
- 🔧 In Progress - Active work items
- 👀 Review - Items in code review
- ✅ Done - Completed items

#### Custom Fields:

- **Priority**: P0 (Must-Have), P1 (Should-Have), P2 (Could-Have)
- **Type**: Initiative, Epic, User Story, Task
- **Effort**: Estimation field (Story Points or Hours)
- **Sprint**: Sprint assignment field

### Automation Rules

#### Enable board sync

1. The workflow recognizes an issue as a story if its body contains `## Story Statement` on its own line. To recognize manually labeled stories without that heading, add `` - `story-label`: `user story` `` to `.pair/adoption/tech/way-of-working.md`. Use the exact label name you apply to the issue.
2. Copy [pair-board-sync.yml](https://github.com/foomakers/pair/blob/main/packages/knowledge-hub/dataset/.github/workflows/pair-board-sync.yml) to `.github/workflows/pair-board-sync.yml`. The CLI does not install workflows. Commit the Pair workflow scripts under `.claude/skills/pair-capability-workflow/scripts/` and your board configuration on the default branch. The PR job checks out that branch before running the scripts.
3. For an organization project, create a fine-grained personal access token. Select the organization as resource owner and limit access to this repository. Grant organization **Projects** read and write, repository **Issues** read and write and **Pull requests** read. Save it as the Actions secret `PAIR_PROJECT_TOKEN` and schedule renewal before it expires. [The default token cannot access Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/automating-projects-using-actions).
4. Open or label a story and check for `"confirmed":true` in **Pair board sync**. Open a same-repository PR with one `Closes #N` line and verify the card reaches the Review column. The workflow also checks reopened, ready-for-review and closed PRs.

Only a sender with write, maintain or admin access linking exactly one card can move it. A fork receives no project secret and selects no card. An unconfigured board produces a notice. [Merge conflicts prevent a PR run](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request). Run `node .claude/skills/pair-capability-workflow/scripts/board-audit.mjs` to inspect drift and repeat with `--apply` to repair it.

#### Board rules

- Move to "In Progress" when assigned
- Move to "Review" when PR opened
- Move to "Done" when PR merged
- Update parent status based on children progress

## Integration with Methodologies

#### → See [../methodology/](../methodology/README.md)

### Scrum Integration

- Sprint planning using GitHub milestones
- Daily standup tracking via board updates
- Sprint review using project insights
- Retrospective action items as GitHub issues

### Kanban Integration

- Continuous flow using GitHub Projects board
- WIP limits via board configuration
- Flow metrics tracking
- Bottleneck identification

## Troubleshooting

### Common Issues

- **MCP Connection**: Verify authentication and server status
- **Permissions**: Ensure proper repository and project access
- **Automation**: Check GitHub Actions permissions
- **Sync Issues**: Verify webhook configurations

### Getting Help

- Check MCP server logs for connection issues
- Verify GitHub API rate limits
- Review project permissions and access rights
- Consult GitHub Projects documentation for advanced features

## Advanced Features

### GitHub CLI Integration

```bash
# Fallback commands when MCP unavailable
gh project list --owner [ORG]

# --project takes the project's TITLE, never its node ID and never its number
# (gh 2.97 documents "-p, --project title"; numbers belong to `gh project`).
# Both flags need the `project` OAuth scope: gh auth refresh -s project
# Passing it at create time is what makes the item a board member —
# see "Item Visibility: Membership and Assignee" below for why that matters
# and for the Step 2b path when this flag is not used.
gh issue create --project "[project title]"
# Add --assignee "[login]" only when explicitly supplied.
gh pr create --assignee "[login]" --project "[project title]"
```

### API Integration

- Custom automation via GitHub API
- Integration with external tools
- Reporting and analytics workflows
- Custom dashboard creation

### Comment on an Issue (cross-link back-link)

The **issue**-comment mechanism (distinct from the PR-review comments documented under Code Review below) — what `/pair-capability-write-issue $mode: comment` resolves for `github-projects`. It writes nothing but the comment: body, labels and project-board fields are untouched.

```bash
gh issue comment <issue-number> --body "PR: https://github.com/<org>/<repo>/pull/<n>"

# re-run check: comments carry no caller id, so posting twice leaves two comments
gh issue view <issue-number> --json comments --jq '.comments[].body'
```

## Code Review & PR Management

### Native story link recipe for `/pair-capability-publish-pr`

Use this recipe only when the resolved PM item is a GitHub issue. Resolve its **owner, repository, and number** from the item URL, and the PR repository and default branch from the code host. On create, put one plain closing line in the PR description's conditional native-link slot. Use `Closes #<number>` for the same repository or `Closes <owner>/<repo>#<number>` for a different repository. GitHub [interprets closing keywords for PRs targeting the default branch](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue). For a non-default base, report `not-linked — non-default base; link manually when eligible`.

Read the PR's `closingIssuesReferences` through `gh api graphql` (query `repository(owner: $owner, name: $repo) { pullRequest(number: $pr) { closingIssuesReferences(first: 100, after: $endCursor) { nodes { number repository { nameWithOwner } } pageInfo { hasNextPage endCursor } } } }`). Start with a null `$endCursor` and page until exhausted. Report `native-linked` only if a node's exact repository and issue number match the resolved item. An inaccessible or incomplete read is `fallback` with the reason and manual-link remedy. Closing on merge requires the adopted explicit story closure and board cascade as well.

On republish, if the complete read confirms the association is missing on a PR targeting the default branch, get the exact story issue and PR node IDs with `gh issue view` and `gh pr view` using each object's repository and `--json id`. Apply [`addCloseIssueReferences`](https://docs.github.com/en/graphql/reference/issues#addcloseissuereferences) using those IDs, then re-read the exact association. If it is still missing, report `not-linked` with the reason and manual-link remedy.

```sh
gh api graphql -f query='mutation($issue:ID!,$pr:ID!){addCloseIssueReferences(input:{issueId:$issue,pullRequestIds:[$pr]}){issue{id}}}' \
  -f issue="$issue_node_id" -f pr="$pr_node_id"
```

The mutation leaves the description intact. Pair's workflow may still need a text link for lookup. If the required `Closes` or split-tool `Refs:` line is missing, report the exact line for manual insertion. GitHub's PR description update API lacks a write precondition.

### PR Review States

GitHub supports three review actions. The `/pair-process-review` skill uses these through a tool-agnostic interface — this section documents the GitHub-specific implementation.

#### Review Actions

| Action             | GitHub API Value    | When to Use                                                |
| ------------------ | ------------------- | ---------------------------------------------------------- |
| Approve            | `APPROVE`           | All review checks pass, no blocking issues                 |
| Request Changes    | `REQUEST_CHANGES`   | Blocking issues found that must be fixed before merge      |
| Comment            | `COMMENT`           | Non-blocking feedback, questions, or suggestions           |

#### MCP-First Approach

```text
# Submit a review (preferred — uses MCP GitHub server)
mcp__github__pull_request_review_write:
  method: create
  owner: [org]
  repo: [repo]
  pullNumber: [N]
  event: APPROVE | REQUEST_CHANGES | COMMENT
  body: "Review summary"
```

#### CLI Fallback

```bash
# When MCP is unavailable
gh pr review [PR_NUMBER] --approve --body "Review summary"
gh pr review [PR_NUMBER] --request-changes --body "Changes needed: ..."
gh pr review [PR_NUMBER] --comment --body "Feedback: ..."
```

#### Pending Review Workflow (Multi-Comment Reviews)

For reviews with line-specific comments, use the pending review pattern:

```text
# Step 1: Create pending review (no event = pending)
mcp__github__pull_request_review_write:
  method: create
  owner: [org]
  repo: [repo]
  pullNumber: [N]

# Step 2: Add line comments to pending review
mcp__github__add_comment_to_pending_review:
  owner: [org]
  repo: [repo]
  pullNumber: [N]
  path: "src/file.ts"
  line: 42
  body: "Comment on this line"
  subjectType: LINE
  side: RIGHT

# Step 3: Submit the pending review
mcp__github__pull_request_review_write:
  method: submit_pending
  owner: [org]
  repo: [repo]
  pullNumber: [N]
  event: REQUEST_CHANGES
  body: "Overall review summary"
```

#### CLI Coverage Gap — Multi-Comment / Inline-Line-Comment Reviews

**The MCP-First path above has no CLI-only equivalent today.** `gh pr review` (the CLI fallback used elsewhere in this section) only ever produces a single summary-body review — it accepts no per-line, per-file comment. On a CLI-first harness (see the [agent-harness framework](../../technical-standards/ai-development/agent-harness/README.md)), `/pair-process-review` therefore cannot produce inline comments through `gh pr review` the way the MCP path does.

**Remedy — the GitHub REST reviews endpoint accepts inline comments directly**, and `gh api` can drive it without MCP:

```bash
gh api \
  --method POST \
  -H "Accept: application/vnd.github+json" \
  /repos/{owner}/{repo}/pulls/{pull_number}/reviews \
  -f event='REQUEST_CHANGES' \
  -f body='Overall review summary' \
  -F 'comments[][path]=src/file.ts' \
  -F 'comments[][line]=42' \
  -F 'comments[][side]=RIGHT' \
  -F 'comments[][body]=Comment on this line'
```

Repeat the `comments[][...]` group (same index across the four fields) for each additional line comment in the same call — the endpoint accepts the full array in one request, matching the MCP path's single-submit shape rather than the pending-review's step-by-step one. `pull_number`, `path`, `line` and `side` (`LEFT`/`RIGHT`) follow the same semantics as the MCP `add_comment_to_pending_review` call above.

This closes the gap: a CLI-first harness (pi, or any harness without the GitHub MCP server configured) can produce a genuinely multi-comment, inline-line review through `gh api` alone. **Verified against a real PR**: [PR #457](https://github.com/foomakers/pair/pull/457) (story #450's own pull request), [review #5001891333](https://github.com/foomakers/pair/pull/457#pullrequestreview-5001891333) — the exact command above, run unmodified, produced a real inline comment attached to a real diff line. GitHub's REST response echoes `position`/`original_position` rather than `line` for this endpoint (a response-shape quirk, not a failure) — the comment still renders at the intended line.

### Merge Strategy

GitHub supports three merge methods. The adopted strategy is configured in [way-of-working.md](../../../../adoption/tech/way-of-working.md) under the Merge Strategy section.

#### Merge Methods

| Method | GitHub API Value | Commit History                        | Best For                          |
| ------ | ---------------- | ------------------------------------- | --------------------------------- |
| Squash | `squash`         | Single commit on target branch        | Feature branches, clean history   |
| Merge  | `merge`          | Merge commit preserving all commits   | Long-lived branches, audit trail  |
| Rebase | `rebase`         | Linear history, no merge commit       | Small PRs, linear history fans    |

#### MCP-First Approach

```text
# Merge a PR (preferred)
mcp__github__merge_pull_request:
  owner: [org]
  repo: [repo]
  pullNumber: [N]
  merge_method: squash | merge | rebase
  commit_title: "[#story-id] feat: description"
  commit_message: "Detailed commit message"
```

#### CLI Fallback

```bash
# When MCP is unavailable
gh pr merge [PR_NUMBER] --squash --subject "[#ID] feat: description" --body "Details"
gh pr merge [PR_NUMBER] --merge
gh pr merge [PR_NUMBER] --rebase
```

### Hierarchy Queries

GitHub Projects supports hierarchical work items (Initiative → Epic → Story). Use these patterns to query parent-child relationships.

#### Check Sub-Issues of a Parent

```text
# Get sub-issues of an epic or initiative (MCP)
mcp__github__issue_read:
  method: get_sub_issues
  owner: [org]
  repo: [repo]
  issue_number: [parent_issue_number]
```

#### CLI Fallback for Hierarchy

```bash
# List sub-issues of a parent issue
gh api repos/[org]/[repo]/issues/[number]/sub_issues

# Check if all children of an epic are done
# Parse the response and check state of each sub-issue
```

#### Recursive Parent Cascade Logic

When closing a story after merge, evaluate the parent hierarchy:

1. **Get parent epic** — read the story's parent issue reference
2. **Get all siblings** — query all sub-issues of the parent epic
3. **Check completion** — if ALL sibling stories have `state: closed`, close the parent epic
4. **Recurse** — repeat for the epic's parent (initiative)

```text
# Step 1: Get epic's sub-issues
mcp__github__issue_read:
  method: get_sub_issues
  owner: [org]
  repo: [repo]
  issue_number: [epic_number]

# Step 2: Check if all sub-issues are closed
# If all closed → close the epic
mcp__github__issue_write:
  method: update
  owner: [org]
  repo: [repo]
  issue_number: [epic_number]
  state: closed
  state_reason: completed

# Step 3: Repeat for initiative (epic's parent)
```

### Item Visibility: Membership and Assignee

**Visibility takes two independent writes, and neither substitutes for the other.**

| Missing            | Symptom                                                                            |
| ------------------ | ---------------------------------------------------------------------------------- |
| Assignee           | Open, on the board, green — and absent from the assignee-filtered view teams read   |
| Project membership | Open, assigned, green — and absent from the board entirely                          |

**Board membership is explicit on GitHub**: an issue and a project item are **distinct objects**. `mcp__github__issue_write` has **no project field at all**, and `gh issue create` produces only the issue **unless you pass `--project`**. Either way membership is a separate decision, made by `--project` at create time or by `addProjectV2ItemById` afterwards (Step 2b below). This is tool-specific — on tools where membership is implicit, the guide says so; never assume the GitHub shape elsewhere.

**Both membership writes need the `project` OAuth scope.** `--project` (on `gh issue create`, `gh pr create`, `gh issue edit --add-project`) and the `addProjectV2ItemById` mutation are both refused by a default `gh auth login` token: `your authentication token is missing required scopes [project]`. Grant it once with `gh auth refresh -s project` — the same scope the `projectV2` queries in Steps 1-3 need, and the same one the token the MCP server runs with must carry. `gh` resolves the project **before** it creates the issue, so a missing scope fails the whole command and **no issue is created**: nothing is half-written, and re-running after the refresh is safe.

**A missing-scope error is reported, never worked around by dropping `--project`.** Retrying without the flag succeeds and lands on exactly the defect this section exists to remove — open, assigned, green, off the board. Same discipline as the status write below: report it, never silently degrade to a create that skips membership.

Resolve assignment per [way-of-working.md](../../../../adoption/tech/way-of-working.md): an omitted create assignee stays unassigned without warning. When explicitly supplied, set it as part of the create and report rejection.

#### Create an Issue with its Membership

**Creating does not imply membership.** Membership is required regardless of assignment, because the two failure modes above are independent: an issue created with an assignee and no membership is open, assigned, green and absent from the board — which is the exact defect this section exists to prevent, and it is reachable through the **most common** path, a follow-up issue filed with no status transition.

```text
# MCP-first — NOTE: issue_write has no project field.
# This call creates the issue; include assignees only when explicitly supplied.
# Step 2b is REQUIRED after it, not optional.
mcp__github__issue_write:
  method: create
  owner: [org]
  repo: [repo]
  title: "[item title]"
  body: "[body — markdown per the item's template]"
  labels: ["[type label]", "[classification labels]"]
  assignees: ["[login]"]  # optional: only when explicitly supplied
```

```bash
# CLI fallback — one shot: --project takes the project's TITLE, never its node
# ID and never its number, and the project is the one named in way-of-working.md.
# Needs the `project` OAuth scope (gh auth refresh -s project); without it the
# command fails and creates NOTHING — report that, never retry without --project.
gh issue create --title "[title]" --body-file [file] --project "[project title]"
# Add --assignee "[login]" only when explicitly supplied.

# Without --project (or after any MCP create): membership is still missing.
# Run Step 2b below — it is idempotent, so it is safe to run unconditionally.
#
# No project named in way-of-working.md at all: omit --project AND skip Step 2b.
# That is the Step 1 no-project outcome, not a workaround — there is no board to
# be absent from, so the item is not invisible.

# Existing issue — run only when an assignee was explicitly supplied; --add-assignee adds without replacing
gh issue edit [NUMBER] --add-assignee "[login]"
```

A pull request needs the same write: `gh pr create --assignee "[login]"`. A PR's `author` is **not** its `assignees`, so an author-only PR is invisible in an assignee-filtered view.

**If the assignee cannot be resolved** (not a repository collaborator, org/SSO restriction): **report it** — never drop it silently, which reproduces the invisibility this recipe exists to prevent.

### Project Board Status Transitions

Update the project board status field for intermediate transitions (Todo → Refined, Refined → In Progress) and final transitions (→ Done).

**Important**: The project board status field is separate from the issue state (open/closed). Updating the issue body text `**Status**: Refined` is **not** the same as updating the board field. Always update the board field via GraphQL mutation.

#### Step 1: Discover Project and Field IDs

```bash
# Find project ID, status field ID, and option IDs
gh api graphql -f query='{
  organization(login: "[ORG]") {
    projectV2(number: [PROJECT_NUMBER]) {
      id
      fields(first: 20) {
        nodes {
          ... on ProjectV2SingleSelectField {
            id name
            options { id name }
          }
        }
      }
    }
  }
}'
```

**Branch on the discovery outcome — this is where "there is no board" is observed, before any item lookup:**

| Discovery outcome                                    | Meaning                                                           | Next                                                      |
| ---------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------- |
| A project id + status field id                       | The board exists                                                  | Step 2                                                    |
| The query **succeeded** and returned **no project**  | No project is configured — there is no board field to write at all | **Skip Steps 2-3** — there is no board field to write; the membership step **no-ops** (see Step 2b) |
| The query **failed** (error, 404, permission denied) | Unknown — not evidence of absence                                 | **Report it.** Never a no-op, never "board write skipped" |

Keep the last two apart: "no project configured" is a **successful** query with an empty result; an error or a permission denial says nothing about whether the project exists, and treating it as absence is how a failed board write disappears into a green report.

#### Step 2: Find the Item ID for the Issue

```bash
# Paginate project items to find the issue
gh api graphql -f query='{
  organization(login: "[ORG]") {
    projectV2(number: [PROJECT_NUMBER]) {
      items(first: 50) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          content { ... on Issue { number } }
        }
      }
    }
  }
}'
# Use pageInfo.endCursor for pagination if needed
```

**Branch on the result — an empty id is a state, not an error to ignore:**

| Lookup result                | Meaning                                    | Next                                        |
| ---------------------------- | ------------------------------------------ | ------------------------------------------- |
| An item id                   | The issue is already a project item        | Step 3                                      |
| No match after the last page | The issue is **not a project item yet**    | **Step 2b**, then Step 3 on the returned id |

(The "no project configured at all" outcome is not reachable here — it is observed in **Step 1**, whose table above owns it.)

Never carry an empty id into Step 3: `updateProjectV2ItemFieldValue` fails with `gh: Could not resolve to a node with the global id of ''`. **And never treat the empty id as "board write skipped" and report success** — a silently skipped board write is exactly how an item ends up open, assigned, green, and absent from the board. Paginate to the last page before concluding "not an item": a match on page 3 that was never fetched looks identical to no match.

**When the issue belongs to more than one project**: target the project named in [way-of-working.md](../../../../adoption/tech/way-of-working.md). Never take the first project found.

#### Step 2b: Add the Issue as a Project Item (idempotent — safe as an unconditional precondition)

Reached whenever Step 2 found nothing, and safe to run even when it found something (see **Idempotent** below) — so the conditional shape is an optimisation, never a requirement. Membership must exist before the status field can be written — the field lives on the **item**, not on the issue.

`[PROJECT_ID]` below comes from **Step 1**: run it first when you arrive here straight from the create recipe rather than through Step 2.

```bash
# Get the issue's node id, then add it to the project
ISSUE_NODE_ID=$(gh api graphql -f query='{
  repository(owner: "[ORG]", name: "[REPO]") {
    issue(number: [ISSUE_NUMBER]) { id }
  }
}' --jq '.data.repository.issue.id')

# Abort if the lookup yielded nothing — same empty-id discipline as Step 3.
# An empty value would send contentId: "" and corrupt the mutation instead of failing.
[ -n "$ISSUE_NODE_ID" ] || { echo "issue node id lookup failed — aborting" >&2; exit 1; }

# Parameterised, never interpolated into the query document: values travel as
# GraphQL variables (-F), so an unexpected value fails cleanly rather than
# rewriting the query. Returns the item id — feed it straight into Step 3.
# Needs the `project` OAuth scope, exactly like --project on the create:
# gh auth refresh -s project. A missing scope is reported, never skipped.
gh api graphql \
  -f query='mutation($project: ID!, $content: ID!) {
    addProjectV2ItemById(input: { projectId: $project, contentId: $content }) {
      item { id }
    }
  }' \
  -F project="[PROJECT_ID]" \
  -F content="$ISSUE_NODE_ID" \
  --jq '.data.addProjectV2ItemById.item.id'
```

**Idempotent**: `addProjectV2ItemById` on an issue that is already an item returns that existing item instead of duplicating it, so this step is safe to run unconditionally — including as a precondition of every status write, without a preceding existence check. Prefer that unconditional shape: a Step 2 that returned a stale or partially-paginated result otherwise reaches Step 3 with no membership.

**No project configured at all**: a project with **no board at all** has no field to write, so the membership step **no-ops** — it is **never a HALT** for a project that legitimately has no board. This is its own degradation, and it is **not** the one in [canonical-states.md](canonical-states.md): that document's write rule 5 **HALTs** when a board _exists_ but no board state maps to the target macrostate. Nor is it the D4 readiness fallback ([definition-of-ready-and-done.md](definition-of-ready-and-done.md)), which is a board that exists and lacks a _Ready column_.

The no-op applies **only** to the Step 1 outcome "discovery succeeded and returned no project". A discovery that **failed** — error, 404, permission denied — is **reported**, never absorbed as a no-op; otherwise this branch launders an error into a success and reproduces the very defect the empty-id rule above forbids.

#### Step 3: Update the Status Field

Requires an item id from Step 2 or Step 2b — the item exists by this point, by construction.

```bash
# Transition to any status (e.g., Ready, In Progress, Done)
gh api graphql -f query='mutation {
  updateProjectV2ItemFieldValue(input: {
    projectId: "[PROJECT_ID]"
    itemId: "[ITEM_ID]"
    fieldId: "[STATUS_FIELD_ID]"
    value: { singleSelectOptionId: "[TARGET_STATUS_OPTION_ID]" }
  }) { projectV2Item { id } }
}'
```

#### Common Transitions

| Transition | When | Triggered by |
|-----------|------|-------------|
| Todo → Refined | Story refinement complete | `/pair-process-refine-story` via `/pair-capability-write-issue $status: Ready` |
| Refined → In Progress | Implementation starts | `/pair-process-implement` — **writes the board field directly** (`/pair-capability-write-issue` Step 7b applied **by reference**: membership → a read that confirms it → the status mutation above) |
| In Progress → Done | PR merged + issue closed | `/pair-process-review` merge step |

### Issue Close (Post-Merge)

Close the issue after merge. The board status transition to Done should happen via the mutation above; closing the issue updates only the issue state.

#### MCP-First Approach

```text
# Close the story issue
mcp__github__issue_write:
  method: update
  owner: [org]
  repo: [repo]
  issue_number: [story_number]
  state: closed
  state_reason: completed
```

#### CLI Fallback

```bash
# Close issue
gh issue close [NUMBER] --reason completed
```

## PR state flow — required checks & branch protection

GitHub mechanics for the two pair checks the [PR state flow](pr-states.md) requires. The **model** (states, synthesis, tier requirements, edge cases) lives in that document; only host specifics live here (R2.12).

### The two pair checks

| Check | Published by | Semantics |
| --- | --- | --- |
| `pair-review` | `/pair-process-review`, as a **commit status** (registered `pending` at PR creation by `/pair-capability-publish-pr`) | `success` on APPROVED, `failure` on CHANGES-REQUESTED, `pending` when the review has not produced a decision (never ran, crashed, timed out) |
| `pair-explicit-approval` | a workflow job (below), also as a **commit status pinned to the PR head SHA** | `success` when the tier does not require explicit approval, when a **human non-author** approving review exists on the current head, or — the fallback for a repository that cannot produce one — when a **human maintainer posted the approval token** `/approve <head-sha>` on the current head ([solo-maintainer token](#the-solo-maintainer-approval-token-single-account-repositories)); `failure` at 🔴 without either |

Both are **required status checks** — a `pending` or absent required check blocks the merge on GitHub exactly like a failing one, which is what makes the review unskippable (R5.7).

#### What each context proves — and what it does not

A commit status is written by `POST /repos/{owner}/{repo}/statuses/{sha}`, which **any principal with push access can call, for any context name**, and branch protection evaluates the **most recent** status per context. There is no producer-identity restriction on a status context unless one is pinned in the protection payload. Read the two checks accordingly:

| Context | What it guarantees | What it does **not** guarantee |
| --- | --- | --- |
| `pair-review` | **Anti-accident**: an absent or `pending` context blocks, so a review that never ran, crashed, or was skipped can never leave the PR mergeable. Verified on a live host. | **Unforgeability.** It is published with the ordinary agent token, so by construction anyone with push access — including the authoring agent — can `POST` `state=success` for the context. It is **not** an authorization control; treat it as "the review cannot be silently skipped", never as "someone independent approved". |
| `pair-explicit-approval` | **Authorization**, to the extent the producer is pinned: the payload below pins the context to the **GitHub Actions app id**, so a status posted by a user token or PAT does not satisfy it, and the job that does post it runs from a trusted ref (property 1 below). | Absolute unforgeability — see the residual immediately below. The only form with no residual is a **GitHub App check-run** whose `app_id` is pinned to an App the repository's own workflows cannot present (Option 4 in ADR-018 — deferred, [#398](https://github.com/foomakers/pair/issues/398)). |

**Residual on the app pin, and the companion repository settings that shrink it.** A status posted by _any_ workflow using the default `GITHUB_TOKEN` is attributed to the GitHub Actions app, so a pull request that **adds** a `pull_request` workflow declaring `permissions: statuses: write` can post the pinned context itself. Two settings close that in practice — apply both when the flow is used as an authorization control:

- **Settings → Actions → General → Workflow permissions: _Read repository contents and packages permissions_.** This removes the implicit write token, so any workflow needing `statuses: write` must request it explicitly in its own YAML — visible in the diff instead of ambient. (It does not _prevent_ an explicit request; that is what the next setting is for.)
- **Require review on workflow changes**: a `CODEOWNERS` entry for `/.github/workflows/**` plus `"required_pull_request_reviews": { "require_code_owner_reviews": true }`, so a PR that edits or adds a workflow needs a human code-owner approval before it can merge — the same human signal the 🔴 gate is asking for.

Stated plainly rather than assumed away: with neither setting applied, `pair-explicit-approval` is hardened (no PAT/user-token path) but not unforgeable, and `pair-review` is forgeable by design. The unforgeable form is the App/check-run path.

**Variables used by every snippet in this section** — defined once, and every call below uses the **same single-variable form** `repos/$REPO/…` (never a two-variable owner+name form, which is what produces `repos/owner/owner/repo/…` and a 404 when `REPO` already holds `owner/repo`):

```bash
REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"   # owner/repo — matches `github.repository`
PR=<pr-number>
# `--repo "$REPO"` like every other call here: unpinned, `gh pr view` resolves the number
# against the CWD's `origin`, which is not `$REPO` whenever `REPO` was supplied from CI
# (`github.repository`) or the block runs from an agent worktree.
HEAD_SHA="$(gh pr view "$PR" --repo "$REPO" --json headRefOid -q .headRefOid)"
```

**Token prerequisite (why a commit status, not a check run).** The Checks API (`POST /repos/{owner}/{repo}/check-runs`) is writable **only by a GitHub App installation token**: with an ordinary user token or PAT it answers `403 You must authenticate via a GitHub App`. The skills that publish the verdict (`/pair-capability-publish-pr` Phase 5, `/pair-process-review` Step 5.4) run agent-side with exactly that ordinary token **whenever no dedicated review identity is configured** — the default — so on that path a check run is not an option for them. The **commit-statuses API** accepts the same token and branch protection treats a status **context** as a required check identically. The token needs `repo:status` (classic PAT) / `Commit statuses: write` (fine-grained); inside a workflow that is `permissions: statuses: write`.

**The App path is the documented exception, and it needs no relay.** With `Review identity: app` configured, the same skills mint an **installation token** agent-side (§ [Dedicated review identity](#dedicated-review-identity), step 4) and POST `/check-runs` directly with it — `pair_review_publication_mode` is what routes them there. Read the rest of this section as the `session`-token case; nothing below requires a workflow or a verdict relay.

### Dedicated review identity

**Optional, and off by default.** With nothing configured the flow runs exactly as documented above: the session token writes, `pair-review` is a commit status, and the verdict is the native review action unless that account authored the pull request (self-review — GitHub rejects a self-approval, so it degrades to a `--comment` review). That is `Review identity: none` in [way-of-working.md](../../../../adoption/tech/way-of-working.md) and it is **not a degradation** — it is the zero-configuration mode.

A **dedicated review identity** is a second principal — a GitHub App installation, or a bot user account — whose credential the review flow uses for its code-host writes instead of the session token. Provisioning it is **project infrastructure**: a registration/seat and a secret, which no skill can create for you. What the flow does is _consume_ it, through the host-agnostic adapter [`review-identity.sh`](../../../assets/review-identity.sh) (`review_identity_kind_ok`, `resolve_identity_mode`, `review_identity_exclusion_ok`, `review_identity_health`, `identity_verdict_event`, `pair_review_publication_mode`, `identity_audit_comment` — seven entry points; `review_identity_exclusion_ok` is the security-critical one, since it is what makes the bot-user 🔴 exclusion a **checked precondition** rather than prose, and a host adapter wired without it lets a bot-user identity with no `REVIEW_IDENTITY_LOGIN` resolve to `identity` and sign the 🔴 approval). The model is in [pr-states.md](pr-states.md); only the GitHub specifics live here (R2.12).

**What it buys:**

| | `Review identity: none` (default) | `bot-user` | `app` (recommended) |
| --- | --- | --- | --- |
| Verdict | native review action; `--comment` on a **self-authored** PR, which the host rejects | native **REQUEST_CHANGES**; native **APPROVE** only where the light row authorizes it, `--comment` otherwise | native **REQUEST_CHANGES**; native **APPROVE** only where the light row authorizes it, `--comment` otherwise |
| `pair-review` | commit status | commit status | **check run** (the Checks API needs an App token) |
| Audit | "who reviewed" is a token in the review body | per-identity in the host's review events | per-identity in review events **and** check runs |
| 🔴 explicit approval | still a second **human** | still a second **human** — but only once `REVIEW_IDENTITY_LOGIN` is provisioned (below): this account types as `"User"` | still a second **human**, by account type — nothing to configure |

**The last row is the point, and it does not move — but the two forms are excluded by two different clauses, and only one of them is free.** `pair-explicit-approval` counts approvals matching `human_approval_jq_filter`.

| Identity form | `user.type` on `GET /pulls/{n}/reviews` | What excludes it from the 🔴 predicate |
| --- | --- | --- |
| `app` (App installation) | `"Bot"` | the **type clause** (`user.type=="User"`) — nothing to configure |
| `bot-user` (machine user account) | `"User"` — **an ordinary user, indistinguishable by type** | the **login clause** (`.user.login != env.REVIEW_IDENTITY_LOGIN`) — inert until you provision the login |

Only a GitHub **App** types as `"Bot"`. A bot _user_ is an ordinary account: without the login clause its approving review satisfies `pair-explicit-approval` exactly like a human's, and a `risk:red` PR with green gates and an APPROVED verdict would reach `ready-to-merge` with no human involvement at all. That is why `Review identity: bot-user` **requires** `REVIEW_IDENTITY_LOGIN` (below), why `review_identity_exclusion_ok` treats a bot-user identity without it as **not healthy** (⇒ `halt`), and why this is a mechanism rather than a rule stated in prose. With it in place, adopting an identity never relaxes the 🔴 rule and a `risk:red` pull request still needs a second human account (ADR-018, amendment 2026-08-28). Two mechanisms live side by side deliberately — the identity signs the ordinary review, a human signs the 🔴 one.

**MANDATORY for BOTH forms — the identity must NOT be an account that opens pull requests in this repository.** Provision a **separate** principal for reviewing, even where an automation already runs under a machine account. This is not a bot-user-only rule: a GitHub App authors pull requests as `<app-slug>[bot]` — the login shape Dependabot appears under — so the cheapest setup, ONE credential for the whole unattended pipeline — the agent that opens the pull request and the review flow alike — hits the rule exactly as a shared bot user does. GitHub rejects a self-authored review action (`422 Can not request changes on your own pull request`), so an identity that is also the PR author cannot deliver the verdict as a review at all: `identity_verdict_event` degrades it to the COMMENT form, and the native APPROVE the light row would authorize is unobtainable on every PR that account opened. The concrete cases are an unattended-delivery project that implements and publishes as `acme-bot` and then declares `Review identity: bot-user` pointing at the same `acme-bot`, and the same project with one App named as both publisher and `Review identity: app`. **Each form's per-run health probe checks it** — the App path in step 6 probe 3, the bot-user path in its `ACTING` comparison — so the misconfiguration is a `halt` before any host write rather than a `422` discovered mid-review. The App probe compares **both** login shapes `gh` can return for one Bot actor: `app/<app-slug>` from the GraphQL read (`gh pr view --json author`) and `<app-slug>[bot]` from the REST one (`gh api repos/{owner}/{repo}/pulls/{n} --jq .user.login`). Comparing one shape only leaves the gate inert on the path that emits the other, which is the same mid-write `422` with an extra step.

**MANDATORY when CHANGING `Review identity` on a repository with pull requests already open — drain them first.** `pair-review` is **dual-form**: a check run on an `app` identity, a commit status on every other mode (`pair_review_publication_mode`). The form is resolved **independently** by `/pair-capability-publish-pr` at PR creation and by `/pair-process-review` at Step 5.4, so a pull request published under one value of `Review identity` and reviewed under another ends up with two independent records under **one required context** — a PR opened while `none` keeps a `pending` **commit status** named `pair-review`, and the later App review publishes a **check run** of the same name. Which record branch protection honours is host-defined; if it honours the stale pending status the PR is unmergeable with nothing in the flow to clear it. Same rule as `pair-explicit-approval`'s (§ [PR state flow — required checks & branch protection](#pr-state-flow--required-checks--branch-protection)): **one producer per required context**. Two exits, and a project must take one:

- **Drain (recommended, and the only exit that always works)** — merge or close every open pull request before changing `Review identity`, so no head carries a record in the outgoing form.
- **Supersede the outgoing form** — after publishing `pair-review` in the resolved form, overwrite the other form on the same head with the same conclusion, so exactly one record stays authoritative:

  ```bash
  # $STATE is `review_check_conclusion`'s answer (`success` / `failure`); $HEAD_SHA / $REPO
  # are the section's shared variables. Run this ONLY on the enablement transition.
  if [ "$(pair_review_publication_mode "$MODE" "$IDENTITY_KIND")" = checks-api ]; then
    # `none`/`bot-user` ➝ `app`: a commit status from the earlier publish would stay pending
    # forever. TWO changes, not one, and both are needed: `Commit statuses: write` on the App
    # registration (step 1) AND `"statuses":"write"` added to step 4's `permissions` payload.
    # An installation access token carries ONLY the subset that payload requests, so with the
    # grant alone this POST answers `403 Resource not accessible by integration`, the stale
    # pending status survives, and the pull request this rule exists to unblock stays blocked.
    # Make both changes ONLY while taking this exit: step 4 requests `permissions` explicitly
    # and GitHub 422s a permission the installation was never granted, so asking for
    # `statuses` before granting it breaks the mint — i.e. every review, not just this one.
    gh api "repos/$REPO/statuses/$HEAD_SHA" -X POST -f context='pair-review' \
      -f state="$STATE" -f description='superseded by the pair-review check run'
  else
    # `app` ➝ `none`/`bot-user`: conclude a check run the retired App left on this head.
    # The Checks API is App-only, so this arm needs the OLD App token — if it is already
    # revoked, draining is the only remaining exit.
    CR="$(gh api "repos/$REPO/commits/$HEAD_SHA/check-runs" \
      --jq '.check_runs[] | select(.name=="pair-review") | .id' | head -1)"
    [ -n "$CR" ] && gh api "repos/$REPO/check-runs/$CR" -X PATCH \
      -f status=completed -f conclusion="$STATE"
  fi
  ```

#### GitHub App (recommended)

Recommended because it is the only form that unlocks the Checks API, and because an App installation token is scoped to the repository rather than to a person's whole account.

1. **Register** the App (Settings → Developer settings → GitHub Apps → New). Repository permissions, and nothing more:
   - `pull_requests: write` — submit the native review, post the audit comment
   - `checks: write` — publish `pair-review` as a check run
   - `contents: read` — read the branch under review
   - `metadata: read` (mandatory for every App)
   - `statuses: write` — **conditional, NOT part of the baseline**: required only by the **supersede** exit of the enablement-transition rule above (clearing the pending `pair-review` **commit status** an earlier `none`/`bot-user` publish left on an open head). Grant it **and** add `"statuses":"write"` to step 4's `permissions` payload **together** — the grant alone is inert, since the token carries only what that payload requests. Take the **drain** exit and neither is needed; add the payload entry without the grant and the mint 422s on every run.
   - Do **not** grant `administration` — the identity must not be able to edit branch protection.
2. **Install** it on the repository (Settings → GitHub Apps → Install), and note the installation id.
3. **Store the credential** per the [security guidelines](../../quality-assurance/security/security-guidelines.md): the App's private key is a secret and **never enters the repository** — no `.pem` committed, no key in an adoption file, no key in a skill argument. Put it in the project's secret store (GitHub Actions secret, or the local secret manager the project already uses) and reference it by name. The repository's deterministic secret scan (D24) is the backstop, not the policy.
4. **Mint the installation token.** Everything below runs as the App's **installation token**, which is not the private key and not a PAT: it is exchanged for one, expires in an hour, and is what `GH_TOKEN` must hold. Inside a workflow, use an action that performs the exchange (`actions/create-github-app-token@v1` with `app-id` + `private-key`, output `token`). Outside one, do it by hand — a JWT signed with the private key, then the installation's access-token endpoint:

   ```bash
   # $APP_ID, $INSTALLATION_ID (from step 2), $PRIVATE_KEY_PEM — from the secret store, never the repo.
   b64() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
   NOW=$(date +%s)
   HEADER="$(printf '{"alg":"RS256","typ":"JWT"}' | b64)"
   PAYLOAD="$(printf '{"iat":%d,"exp":%d,"iss":"%s"}' "$((NOW - 60))" "$((NOW + 540))" "$APP_ID" | b64)"
   SIG="$(printf '%s.%s' "$HEADER" "$PAYLOAD" | openssl dgst -sha256 -sign <(printf '%s' "$PRIVATE_KEY_PEM") | b64)"
   JWT="$HEADER.$PAYLOAD.$SIG"
   # curl, not `gh api`: the exchange is the one call authenticated with the App JWT rather
   # than a token, and GitHub documents it with an explicit `Authorization: Bearer <JWT>`
   # header. Do not assume gh's own auth scheme is accepted here — a 401 at this step is
   # indistinguishable from a bad signature and costs an hour of setup debugging.
   # `permissions` is requested EXPLICITLY: GitHub answers 422 when the installation was
   # never granted one of them, which makes the exchange itself the run-time write-grant
   # probe (step 6) — a read-only grant then fails at mint time, not mid-review.
   # It cuts both ways: the token carries ONLY this subset, so a permission granted on the
   # App but absent HERE is not in the token and its first write 403s. The baseline below is
   # exactly what the flow writes; the supersede exit of the enablement-transition rule is
   # the one documented addition — append `"statuses":"write"` while taking that exit, and
   # only once the App holds the grant (an ungranted request 422s the mint for every run).
   TOKEN_JSON="$(curl -sS -X POST \
     -H "Authorization: Bearer $JWT" -H 'Accept: application/vnd.github+json' \
     -d '{"permissions":{"pull_requests":"write","checks":"write","contents":"read"}}' \
     "https://api.github.com/app/installations/$INSTALLATION_ID/access_tokens")"
   # SAVE THE SESSION CREDENTIAL FIRST. The `export GH_TOKEN` below replaces it
   # PROCESS-GLOBALLY, and the flow still needs it: the `pr-state:*` label is written by the
   # SESSION token in every mode (it is a board view, not one of the identity's three
   # attributed writes, and the App baseline above does not request the `issues` grant the
   # labels endpoint needs). Overwrite it unsaved and that write is refused — a refusal the
   # flow declares NON-BLOCKING, so every review on the App path reports `pr-state label:
   # not applied` and the board view the labels drive stays permanently empty. Scope the
   # label write to this variable: `GH_TOKEN=$SESSION_GH_TOKEN gh pr edit …`.
   SESSION_GH_TOKEN="${GH_TOKEN:-}"
   export SESSION_GH_TOKEN
   GH_TOKEN="$(printf '%s' "$TOKEN_JSON" | jq -r '.token // empty')"
   export GH_TOKEN                                   # every `gh` call below uses this
   # The App's own SLUG, captured here because `GET /app` is a JWT endpoint (the
   # installation token answers 403). It is what the App authors pull requests as —
   # `<slug>[bot]` — so step 6's probe 3 needs it to check the identity is not this PR's
   # author. Capture it now or that probe cannot run.
   APP_SLUG="$(curl -sS -H "Authorization: Bearer $JWT" -H 'Accept: application/vnd.github+json' \
     https://api.github.com/app | jq -r '.slug // empty')"
   export APP_SLUG
   ```

   The token is short-lived by design: mint it per run, never store it. Inside a workflow the same explicit request is `permission-pull-requests: write` + `permission-checks: write` + `permission-contents: read` on `actions/create-github-app-token@v1` (plus `permission-statuses: write` **only** while taking the supersede exit, matching the payload above), and the step fails the same way when a grant is missing; that action also exposes the slug as its `app-slug` output, which is `$APP_SLUG` on that path.

5. **Verify ONCE, at setup** — the probes that can only be answered by WRITING. A read probe cannot prove a write grant, and a `403` discovered later lands mid-flow, after `pair-review` was already published. Every probe below runs with that installation token, and none of them runs per review (step 6 is the per-run health check):

   ```bash
   REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
   PR=<pr-number>                                    # an open PR to probe against
   # PINNED, like the `repos/$REPO/…` calls below: unpinned this reads the CWD's `origin`,
   # so a `$REPO` supplied from CI (`github.repository`) that differs from the checkout's
   # origin yields a FOREIGN head SHA and probe 1 answers `422 No commit found for SHA` —
   # an error the diagnosis below does not cover, met while debugging App setup.
   HEAD_SHA="$(gh pr view "$PR" --repo "$REPO" --json headRefOid -q .headRefOid)"

   # 1. checks: write — leaves a `pair-identity-probe` check run on $HEAD_SHA (see the note below).
   gh api "repos/$REPO/check-runs" -X POST -f name=pair-identity-probe \
     -f head_sha="$HEAD_SHA" -f status=completed -f conclusion=neutral   # 201 ⇒ checks: write

   # 2. pull_requests: WRITE — a read probe cannot prove it. Post and delete a scratch
   #    PR comment (issue comments and reviews share the `pull_requests` permission).
   CID="$(gh api "repos/$REPO/issues/$PR/comments" -X POST -f body='pair identity write probe' --jq .id)"
   gh api "repos/$REPO/issues/comments/$CID" -X DELETE                   # 204 ⇒ write granted
   ```

   **These probes leave artifacts on a real pull request**: the check run stays on `$HEAD_SHA` (check runs cannot be deleted — pick a scratch PR, or accept a `neutral` `pair-identity-probe` entry in the checks list), and the write probe creates then deletes a comment. **Run them once at setup, never per review** — that is precisely why they are not the flow's health input.

   A `403` on the check-run probe means `checks: write` was not granted or the App is not installed on this repository; a `403` on the write probe means the grant is `pull_requests: read`. Either is a **configured-but-broken** identity, and the flow HALTs on it rather than falling back to the session user.

6. **Check the identity's health on EVERY run** — this is `resolve_identity_mode`'s `healthy` input, and it is computed on the run that uses it, never remembered from setup. All three probes are **cheap and artifact-free**: they write nothing to the pull request, so they can run before every review and every publish.

   ```bash
   # 1. AUTH_OK — the credential authenticates AND the identity is scoped to THIS repo.
   #    `gh api user` does NOT work here: an installation token is not associated with a
   #    user and answers `403 Resource not accessible by integration`.
   #    MEMBERSHIP, not reachability: the token is scoped to the INSTALLATION, which is
   #    org-wide, so `/installation/repositories` answers 200 in a repository the App was
   #    never installed on. Testing `.total_count` there passes health, runs the whole
   #    review, and 404s on the FIRST host write — into the mid-write HALT, with a
   #    diagnostic blaming a revoked grant. `$REPO` (the section's shared variable,
   #    `owner/repo`) must appear in the list.
   #    `-F` is load-bearing: without it `grep -qx` reads `$REPO` as a BASIC REGEX, and a
   #    repository name routinely contains `.`. `$REPO=acme/pair.js` then matches a listed
   #    `acme/pairXjs` — membership asserted on a repository the App was never installed on,
   #    straight back into the 404 this probe exists to rule out.
   AUTH_OK=0
   gh api /installation/repositories --paginate --jq '.repositories[].full_name' 2>/dev/null |
     grep -Fqx "$REPO" && AUTH_OK=1

   # 2. PERMS_OK — the grants, observed WITHOUT writing: step 4's exchange IS the
   #    write-grant probe, because it requested `permissions` explicitly and GitHub 422s
   #    when the installation lacks one. Read the answer it already returned.
   PERMS_OK=0
   [ -n "${GH_TOKEN:-}" ] &&
     [ "$(printf '%s' "$TOKEN_JSON" | jq -r '.permissions.pull_requests')" = write ] &&
     [ "$(printf '%s' "$TOKEN_JSON" | jq -r '.permissions.checks')" = write ] && PERMS_OK=1

   # 3. The identity must not be the PR's own AUTHOR (the MANDATORY rule for both forms,
   #    above). An App CAN author pull requests, so this is CHECKED here, never assumed
   #    away. Reading the author and not comparing it would leave the one-App setup (same
   #    credential publishes the PR and reviews it) to fail on the first write instead.
   #    TWO LOGIN SHAPES, and both are compared, because `gh` renders a Bot actor
   #    differently per API: `gh pr view --json author` goes through
   #    GraphQL and answers
   #    `app/<slug>`, while the REST read (`gh api "repos/$REPO/pulls/$PR" --jq
   #    .user.login`) answers `<slug>[bot]`. MEASURED on a public App-authored PR:
   #      gh pr view 14276 --repo cli/cli --json author -q .author.login ⇒ app/dependabot
   #      gh api repos/cli/cli/pulls/14276 --jq .user.login              ⇒ dependabot[bot]
   #    Comparing against ONE shape leaves the gate INERT on the path that emits the other:
   #    health passes, the whole review runs, and only the final submission answers
   #    `422 Can not request changes on your own pull request` — a mid-write HALT on every
   #    review. A bot-user identity is a plain User and compares literally on both paths.
   #    $APP_SLUG comes from step 4: `GET /app` is a JWT endpoint, so the installation
   #    token cannot read it here. Unknown slug ⇒ unknown health ⇒ not healthy.
   #    IT PRINTS ITS OWN REASON. This probe encodes a THIRD, distinct failure while
   #    reusing $PERMS_OK — the flag that means "the required grants were OBSERVED". A
   #    silent zero therefore makes `review_identity_health` emit the grant-shaped
   #    diagnostic ("the identity's required permissions were not observed on this run"),
   #    which points the operator of the one-credential pipeline — the likeliest
   #    misconfiguration, and the one this probe exists for — at App grants that are
   #    correct, with nothing in the trail naming authorship.
   #    AN UNREADABLE AUTHOR IS NOT "NOT THE AUTHOR". If the read fails (network, a wrong
   #    $PR, a token that cannot read the pull request) $PR_AUTHOR is empty, the `case`
   #    matches neither shape, and a silent pass would let the one-credential pipeline —
   #    the likeliest misconfiguration, and the one this probe exists for — reach the
   #    native review and meet `422 Can not request changes on your own pull request`
   #    mid-write, the expensive diagnosis this probe promises to prevent. Unknown
   #    authorship is unknown health, exactly as an unset $APP_SLUG is below.
   if ! PR_AUTHOR="$(gh pr view "$PR" --repo "$REPO" --json author -q .author.login)" || [ -z "$PR_AUTHOR" ]; then
     echo "review-identity: the pull request's author could not be read, so the author comparison could not run — unknown authorship is unknown health. Not a grant problem: check \$PR and the token's access to this pull request." >&2
     PERMS_OK=0
   else
     case "$PR_AUTHOR" in
       "app/${APP_SLUG:-}" | "${APP_SLUG:-}[bot]")
         echo "review-identity: the identity ($PR_AUTHOR) is this pull request's AUTHOR — not a grant problem. See § Dedicated review identity, MANDATORY for BOTH forms: the review identity must not be an account that opens pull requests in this repository." >&2
         PERMS_OK=0
         ;;
     esac
   fi
   if [ -z "${APP_SLUG:-}" ]; then
     echo "review-identity: \$APP_SLUG is unset, so the author comparison could not run — unknown authorship is unknown health. Capture the slug at mint time (step 4: GET /app is a JWT endpoint)." >&2
     PERMS_OK=0
   fi
   ```

   **A `403`/`422` met MID-WRITE is a HALT, not a fallback.** These probes make that rare, not impossible (a grant can be revoked between the probe and the write). If any identity write in the flow is refused, report it against the artifact that failed, stop, and point at this section — never retry with the session token, and never publish `pair-review` as though the review had landed. **The one exception is the `pair-review` publication itself**: a refusal there is reported `pair-review: NOT PUBLISHED — advisory` and the flow continues (the consumer skills' Graceful Degradation), since the verdict still lives in the native review and enforcement is simply advisory until publication works.

7. **Publish `pair-review` as a check run** on the App path (the commit-status form stays exactly as documented above for every other path):

   ```bash
   source .pair/knowledge/assets/review-identity.sh
   source .pair/knowledge/assets/pr-state.sh

   # The three inputs, from their real sources — none of them is ambient.
   # 1. IDENTITY_KIND — the `Review identity` value in adoption, forwarded VERBATIM. The
   #    read is TWO questions, deliberately: is the key THERE, and does its value PARSE.
   WOW=.pair/adoption/tech/way-of-working.md
   # 1a. PRESENCE — anchored to a KEY at the START OF A LINE, with the DECORATIONS an
   #     adopter plausibly hand-writes it in ENUMERATED, since the HALT below hangs off this
   #     answer: blockquote markers (`>`, repeatable), an ATX heading (`#`..`######`), a list
   #     bullet (`-`/`*`), bold markers, in that order, any of them omitted. So all of
   #     `- **Review identity**: app`, `* Review identity: app`, `## Review identity: app`
   #     and `> - **Review identity**: app` answer PRESENT. A shape outside this set reads as
   #     ABSENT ⇒ `none` ⇒ `session` — the silent session-token fallback this read exists to
   #     prevent — so extend the class rather than assume it covers whatever an adopter
   #     wrote. It is NOT format-agnostic about
   #     POSITION: a bare `grep -qi 'Review
   #     identity'` matches PROSE ("we use no dedicated review identity — reviews run with
   #     the session token"), and a phrase-then-colon match that is not line-anchored still
   #     matches prose mid-sentence ("A note on review identity: we deliberately run none").
   #     Either way the extraction is empty and the HALT below fires on a project that
   #     configured nothing — a permanent review outage pointing at a key it never wrote.
   #     The line anchor still catches both unparseable shapes the design must HALT on:
   #     `- Review identity: app` (no bold) and `**Review identity**: bot-user` (no bullet)
   #     are line-leading, colon-terminated keys.
   IDENTITY_KEY_PRESENT=0
   grep -qiE '^[[:space:]]*(>[[:space:]]*)*(#{1,6}[[:space:]]*)?[-*]?[[:space:]]*\*{0,2}Review identity\*{0,2}[[:space:]]*:' "$WOW" && IDENTITY_KEY_PRESENT=1
   # 1b. VALUE — the shipped form is a markdown BULLET with bold markers and a backticked
   #     value (`- **Review identity**: `app` — ...`), so strip bullet, bold and backticks
   #     and keep the bare kind. An expression anchored at `^Review identity:` matches nothing.
   IDENTITY_KIND="$(sed -n 's/^-[[:space:]]*\*\*Review identity\*\*:[[:space:]]*`\{0,1\}\([a-z-]*\).*/\1/p' "$WOW" | head -1)"
   # 1c. PRESENT BUT UNPARSEABLE IS NOT `none`. `- Review identity: app` (no bold) and
   #     `**Review identity**: bot-user` (no bullet) both extract to EMPTY. Defaulting that
   #     to `none` would mean "no identity configured" ⇒ MODE=session ⇒ the review, and on a
   #     host that accepts it the APPROVE, written with the SESSION token on a repository
   #     that provisioned an identity — and no HALT, because the flow never learned one was
   #     configured. So the vocabulary is checked by the adapter (one source, no drift with
   #     `review_identity_exclusion_ok` / `pair_review_publication_mode`), and only a
   #     genuinely ABSENT key becomes `none`.
   #     ORDER THE CHECK ON PRESENCE, not on the value. On the DEFAULT path — the key
   #     genuinely absent, every project that has not opted in — the extraction is empty,
   #     and calling the validator with it prints its own HALT-flavoured diagnostic
   #     ("`empty` is not a Review identity value … HALT and fix the key") before the
   #     fallback assigns `none`: an alarming, contradicted line in the trail of every
   #     review and every publish on a correctly configured repository, naming a key the
   #     project deliberately does not have. The validator is for a key that IS there.
   if [ "$IDENTITY_KEY_PRESENT" = 1 ]; then
     if ! review_identity_kind_ok "$IDENTITY_KIND"; then
       echo "review-identity: $WOW carries a 'Review identity' key whose value does not parse — configured-but-unusable, HALT (never 'none'). Write it as the shipped bullet: - **Review identity**: \`app\` — see this section." >&2
       exit 1
     fi
   else
     IDENTITY_KIND=none
   fi
   # 2. IDENTITY_CONFIGURED — 1 for any value other than `none`.
   IDENTITY_CONFIGURED=0
   [ "$IDENTITY_KIND" != none ] && IDENTITY_CONFIGURED=1
   # 3. IDENTITY_HEALTHY — computed on THIS run from step 6's artifact-free probes
   #    ($AUTH_OK, $PERMS_OK), never remembered from setup: step 5's probes leave
   #    undeletable artifacts, so they cannot run per review, and nothing persists their
   #    result. The adapter folds in the exclusion precondition and answers 1 or 0;
   #    unknown is never healthy, so a repository that skipped step 6 gets `halt`, not a
   #    silent session fallback.
   #    THE LOGIN ARGUMENT IS $RV — the value the per-run probe READ BACK from the
   #    repository variable, which is what `${{ vars.REVIEW_IDENTITY_LOGIN }}` resolves to
   #    in the `pair-explicit-approval` job. Passing an ambient `$REVIEW_IDENTITY_LOGIN`
   #    here would let a set-in-the-shell-only login satisfy the exclusion precondition
   #    while the gate's clause stays inert (see the bot-user probe below). On the App path
   #    the argument is not read at all — an App is excluded by account type — so `$RV`
   #    being empty there is correct and harmless.
   #    THE ACTING ARGUMENT IS $ACTING — the login the identity's OWN credential answers
   #    with on this run (`gh api user --jq .login`, set by the bot-user probe). The adapter
   #    compares the two on the machine-user form: a provisioned login that names a
   #    DIFFERENT account (rotated seat, typo in the variable) excludes that other login,
   #    while the account actually acting stays inside the 🔴 human predicate. Unset ⇒ not
   #    excluded ⇒ not healthy. On the App path it is not read, like `$RV`.
   IDENTITY_HEALTHY=0
   if [ "$IDENTITY_CONFIGURED" = 1 ]; then
     IDENTITY_HEALTHY="$(review_identity_health "$IDENTITY_KIND" "${AUTH_OK:-0}" \
       "${PERMS_OK:-0}" "${RV:-}" "${ACTING:-}")"
   fi

   MODE="$(resolve_identity_mode "$IDENTITY_CONFIGURED" "$IDENTITY_HEALTHY")"
   [ "$MODE" = halt ] && exit 1
   # $REPO / $HEAD_SHA: the section's shared variables (above). $VERDICT / $VERDICT_SUMMARY:
   # the review decision and its one-line summary, from the review flow's decision step.
   STATE="$(review_check_conclusion "$VERDICT")"
   [ "$STATE" = pending ] && { echo "no decision yet — leaving the pending check in place"; exit 0; }
   if [ "$(pair_review_publication_mode "$MODE" "$IDENTITY_KIND")" = checks-api ]; then
     gh api "repos/$REPO/check-runs" -X POST \
       -f name='pair-review' -f head_sha="$HEAD_SHA" \
       -f status=completed -f conclusion="$STATE" \
       -f 'output[title]=pair review' -f "output[summary]=$VERDICT_SUMMARY"
   fi
   ```

   The same `pending`-first discipline applies: the pending check is registered at PR creation, and only a real decision resolves it. **One producer per required context**: this snippet publishes the check run and nothing else, so on a head that already carries a `pair-review` **commit status** from a publish that ran before `Review identity` became `app`, add the supersede write from the enablement-transition rule above — or drain the open pull requests before switching, which is the exit that needs no extra grant.

#### Bot user (alternative)

A second GitHub **user** account, invited to the repository with **write** access (never admin), authenticated with its own fine-grained PAT:

- `Pull requests: write` (`pull_requests: write`) — the native review and the audit comment
- `Commit statuses: write` (`repo:status` on a classic PAT) — publish `pair-review` as a commit status
- `Contents: read`
- `Variables: read` (`actions_variables:read` on a fine-grained PAT; covered by `repo` on a classic one) — the only grant here that no WRITE needs, and it is **required**: the per-run health probe below reads `REVIEW_IDENTITY_LOGIN` back from the repository variables **with this token**. The `gh variable set`/`gh variable get` further down runs under the MAINTAINER's token, so provisioning succeeds without it and the gap surfaces only at review time — the read answers `403 Resource not accessible by personal access token`, health resolves `0`, and every review and every publish on the repository HALTs with the setup otherwise complete

Same secret rule: the PAT lives in the secret store, never in the repository. It costs a seat on paid plans and it does **not** unlock the Checks API (that is App-only), so `pair_review_publication_mode` keeps it on the commit-status form. A user token _is_ associated with a user, so here `gh api user --jq '.login, .type'` is the right probe (expect `"User"`).

The section's MANDATORY rule applies here in full — this account must not open pull requests in this repository — and the last line of the probe below is what enforces it.

**Per-run health, artifact-free** (this form's equivalent of the App path's step 6 — the `healthy` input, computed on every run):

```bash
ACTING="$(gh api user --jq .login)"                                   # 200 ⇒ PAT valid
# THE LOGIN COMES FROM THE REPOSITORY VARIABLE, READ BACK ON THIS RUN — never from the
# agent's ambient environment. The 🔴 clause this health check exists to arm is evaluated
# in the `pair-explicit-approval` workflow from `${{ vars.REVIEW_IDENTITY_LOGIN }}` (below),
# so the variable is the ONLY value that can make the clause fire. Gating on an exported
# `$REVIEW_IDENTITY_LOGIN` instead would pass health on a repository where `gh variable set`
# was never run (or where the login was stored as a SECRET, or scoped to an Environment
# this `pull_request_target` job does not use): the flow would run as `identity` while the
# gate resolved the variable to the empty string, making the clause `.user.login != ""` —
# true for EVERY account — so an APPROVED review by the bot on a `risk:red` head would
# satisfy the explicit HUMAN approval. Read the variable, or the identity is not healthy.
# The read needs `Variables: read` on this PAT (the grant list above) — the one grant no
# WRITE needs, so a PAT provisioned for the writes alone answers 403 HERE and nowhere else.
# ITS EXIT STATUS IS CAPTURED, never swallowed with `|| true`: a REFUSED read (403, grant
# missing), an UNSET variable (404) and a genuinely dead credential would otherwise all
# collapse into AUTH_OK=0, and `review_identity_health` would then report "the identity's
# credential did not authenticate on this run" about a credential that answered 200 one
# line above — sending the operator to re-issue a PAT that is fine while the actual cause
# (a missing read grant, or a variable never set) appears nowhere in the trail. Each cause
# PRINTS ITS OWN REASON before zeroing the flag, the rule the authorship check below follows.
AUTH_OK=0
RV=""
if [ -z "$ACTING" ]; then
  : # No login: the PAT itself did not authenticate. This is the ONE case health's own
    # auth diagnostic fits, so let it speak — nothing to add here.
elif ! RV="$(gh api "repos/$REPO/actions/variables/REVIEW_IDENTITY_LOGIN" --jq .value 2>/dev/null)"; then
  RV=""
  echo "review-identity: REVIEW_IDENTITY_LOGIN could not be READ BACK from the repository variables — 403 ⇒ this PAT lacks 'Variables: read' (add it; see the grant list in § Dedicated review identity, Bot user), 404 ⇒ the variable was never set (run 'gh variable set REVIEW_IDENTITY_LOGIN' below). Not a credential failure: 'gh api user' answered '$ACTING'. The 🔴 exclusion clause is inert without this variable, so the identity is NOT healthy." >&2
elif [ "$ACTING" != "$RV" ]; then
  # The acting login must MATCH the provisioned variable: the 🔴 exclusion clause names that
  # login, so an identity acting under a different account is not the one being excluded.
  echo "review-identity: the acting account '$ACTING' is not the login REVIEW_IDENTITY_LOGIN names ('$RV') — the 🔴 exclusion clause excludes THAT login, so this identity is not the one being excluded. Not a credential failure: 'gh api user' answered 200. Fix the variable, or run the identity under the account it names." >&2
else
  AUTH_OK=1
fi
PERM="$(gh api "repos/$REPO/collaborators/$ACTING/permission" --jq .permission)"
PERMS_OK=0
case "$PERM" in write | admin) PERMS_OK=1 ;; esac
# And the identity must not be this PR's author (the MANDATORY rule for both forms, above).
# It PRINTS ITS OWN REASON before zeroing the flag: `PERMS_OK` means "the required grants
# were observed", so a silent zero here makes `review_identity_health` emit the grant-shaped
# diagnostic for an authorship problem — sending the operator to re-inspect permissions that
# are correct, with nothing in the trail naming the actual cause.
# AN UNREADABLE AUTHOR IS NOT "NOT THE AUTHOR" either: a failed or empty read used to
# compare unequal and pass, so the one-credential pipeline (the bot publishes the PR and is
# declared `Review identity: bot-user`) plus a transient author read resolved HEALTHY and
# HALTed mid-review on the host's `422 Can not request changes on your own pull request`.
# Unknown authorship is unknown health, and it names itself like every other cause here.
if ! PR_AUTHOR="$(gh pr view "$PR" --repo "$REPO" --json author -q .author.login)" || [ -z "$PR_AUTHOR" ]; then
  echo "review-identity: the pull request's author could not be read, so the author comparison could not run — unknown authorship is unknown health. Not a grant problem: 'gh api user' answered '$ACTING'. Check \$PR and this PAT's access to the pull request." >&2
  PERMS_OK=0
elif [ "$ACTING" = "$PR_AUTHOR" ]; then
  echo "review-identity: the identity ($ACTING) is this pull request's AUTHOR — not a grant problem. See § Dedicated review identity, MANDATORY for BOTH forms: the review identity must not be an account that opens pull requests in this repository." >&2
  PERMS_OK=0
fi
```

Neither probe writes anything. A classic PAT's scopes are also readable from the `X-OAuth-Scopes` response header (`gh api -i user`); a fine-grained PAT exposes none, which is why the write grant is proved once at setup and a `403`/`422` met **mid-write is a HALT** — reported against the artifact that failed, never retried with the session token.

**MANDATORY for this form — provision `REVIEW_IDENTITY_LOGIN`.** `"User"` is the answer that makes this account indistinguishable from a human on the reviews API: without the login clause its approving review satisfies `pair-explicit-approval`, and the 🔴 human gate is gone. Set the login as a repository **variable** (not a secret — it is not sensitive and the job needs it in plain text), so the `pair-explicit-approval` job can exclude it:

```bash
BOT_LOGIN="$(GH_TOKEN=$BOT_PAT gh api user --jq .login)"
gh variable set REVIEW_IDENTITY_LOGIN --body "$BOT_LOGIN"     # repo variable, read by the job below
gh variable get REVIEW_IDENTITY_LOGIN                          # verify: must echo the bot's login
```

That **repository variable** — not an exported shell/CI environment variable of the same name — is the health input `review_identity_exclusion_ok user "$RV" "$ACTING"` checks, where `$RV` is the value the per-run probe above read back with `gh api "repos/$REPO/actions/variables/REVIEW_IDENTITY_LOGIN"` and `$ACTING` is the login that probe's own credential answered with. **Unset ⇒ the identity is not healthy ⇒ `resolve_identity_mode` yields `halt`**, and no review is written at all. Reading it back per run is what makes that sentence true: the clause it arms lives in the `pair-explicit-approval` job and resolves `${{ vars.REVIEW_IDENTITY_LOGIN }}`, so a login that exists only in the agent's environment leaves the gate comparing against the empty string while health reports green. A variable that is present but names a **different** account fails the probe — and `review_identity_exclusion_ok` itself, which is why it is a contract every host adapter inherits rather than this snippet's own rule — for the same reason: the excluded login must be the one acting. Keeping the bot out of the repository's human-reviewer set is still good hygiene, but it is no longer the containment — the login clause is. The App form needs none of this because it types as `"Bot"`.

#### Failure modes, and what each one does

| Situation | `resolve_identity_mode` | Behavior |
| --- | --- | --- |
| Nothing configured — the key absent, or its value `none` | `session` | Today's mode, in full. Not an error, not reported as a degradation. |
| The key **present** but its value unparseable (`- Review identity: app` — no bold; `**Review identity**: bot-user` — no bullet) | `halt` (before `resolve_identity_mode` is even called) | `review_identity_kind_ok` rejects it, so the read HALTs with a pointer here. Deliberately **not** `none`: `none` means _no identity_, which resolves `session` and would write the review with the session token on a repository that provisioned an identity — silently, since the flow would never learn one was configured. |
| Configured and the probes pass | `identity` | Native verdict; check run on the App path. |
| Configured, credential invalid / expired | `halt` | **HALT** with a pointer back to this section. Never a session-user fallback. |
| Configured, a permission missing (`403` on a probe) | `halt` | Same — the setup is incomplete, and acting as the human whose token is loaded would misattribute the review. |
| Configured, health unknown (the per-run probes of step 6 not run, network error) | `halt` | Fail-safe: unknown is not healthy. `review_identity_health` answers `0` for any probe outcome that is not exactly `1`. |
| Configured, and the identity **is the pull request's author** | `halt` — the per-run probe catches it (App: probe 3, against **both** login shapes, `app/<app-slug>` and `<app-slug>[bot]`; bot user: the `ACTING` comparison) | A provisioning error, caught **before any host write**: the identity must not open pull requests here. Where a host adapter runs no such probe, or the authorship read failed, the in-flow fail-safe still holds — `identity_verdict_event` returns **COMMENT**, so the verdict is published in full with its token leading the body while the native event (including the light row's APPROVE) is unobtainable on that PR. |
| A grant revoked between the probe and the write (`403`/`422` mid-write) | — | **HALT** on the refused write, reported against the artifact that failed. Never retried with the session token, and `pair-review` is never published as though the review had landed. |
| Configured as `bot-user`, `REVIEW_IDENTITY_LOGIN` not provisioned **as a repository variable** — absent, stored as a secret, scoped to an unused Environment, or naming another account (an exported env var of the same name does **not** count: the probe reads the variable back from the host) | `halt` | `review_identity_exclusion_ok` fails, so the identity is not healthy. Deliberately a HALT and not a warning: this is the one misconfiguration that would let a machine account satisfy the 🔴 explicit **human** approval — the gate job resolves `${{ vars.REVIEW_IDENTITY_LOGIN }}` to the empty string and its clause matches every account. |
| Configured as `bot-user`, the variable **provisioned correctly** but the identity's PAT lacks `Variables: read` | `halt` | The per-run read answers `403` under the BOT's token while `gh variable get` succeeded under the maintainer's, so the setup looks complete and every review halts. The probe reports the refused **read** (`Variables: read` / the variable never set) instead of letting it surface as a credential failure — the credential answered `200` on the line above. Add the grant; it is in the list under _Bot user_. |

Do not "fall back to the session token so the review still runs". A review recorded against the maintainer's account, that the maintainer did not perform, is a worse outcome than a stopped review — and it is exactly the misattribution a dedicated identity exists to prevent.

#### Adoption-gated light auto-approval (off unless declared)

When a repository declares the `light` family in `## Tag Projection` (`tech/risk-matrix.md`), the identity may submit a **native approving review** on a PR that carries the `light` tag, is **below 🔴**, and has already synthesized `ready-to-merge` — so a light PR becomes mergeable with no human action. On a repository that sets `"required_approving_review_count": 1` or more (the payload below ships `0`, so this only bites where a project raised it), that review is what satisfies the host's approvals rule.

**Why it is this row and not every approving verdict.** `light_auto_approve_allowed` in [`pr-state.sh`](../../../assets/pr-state.sh) is the third argument of `identity_verdict_event` — it is the sole authority for an `APPROVE` event **the identity signs** (in `session` mode no identity acts and the argument is not read). An approving verdict the row does not authorize is submitted as a **COMMENT-form review** (verdict token leading the body), so it never satisfies `required_approving_review_count` on the project's behalf. Without that wiring the gate would be decorative: any green/yellow PR with an APPROVED verdict would be auto-approved, `light` tag or not, declaration or not. Every identity action writes the audit comment `identity_audit_comment` renders — the authorized approval, the unauthorized one, and the block. **Nothing here reads the change**: the row consumes a tag and a declaration (D18).

Two containments are worth stating on the host page, because this is where someone will try to shortcut them:

- **The declaration is the gate, not the label.** A hand-applied `light` label on a repository that declares no `light` projection triggers nothing. Do not add the label family to the repository "so the flow can use it" — provisioning a label is not declaring a projection. **That containment is conditional, and the residual belongs with it:** it holds only on repositories that never opted in. On one that HAS declared the family — and that sets `required_approving_review_count >= 1` — anyone with **write or triage** access can label their own PR `light` + `risk:green`, and the identity's approving review then satisfies the host rule with no second human. Nothing in the flow verifies **who** applied the label, so `light` becomes a **merge-authorizing capability** and declaring the family means access-controlling it: apply `light` only from classification (the refinement/review skills), and restrict manual application — GitHub has no per-label ACL, so the practical controls are keeping write access small and auditing label events (`gh api "repos/$REPO/issues/$PR/events" --jq '.[] | select(.event=="labeled")'`), or requiring a `CODEOWNERS`-reviewed classification change. The 🔴 gate is unaffected either way (`light` is inert at red).
- **It never touches 🔴.** `required_approving_review_count` is a _host_ rule; `pair-explicit-approval` is the pair rule, and it still demands a human. A `light` label on a `risk:red` PR is inert.

### Provision the `pr-state:*` labels (once per repository)

Labels are never auto-created: `gh pr edit --add-label pr-state:to-be-reviewed` fails with `not found` until they exist.

```bash
gh label create "pr-state:to-be-reviewed" --color "fbca04" --description "PR open, not yet cleared" --force
gh label create "pr-state:ready-to-merge" --color "0e8a16" --description "Gates green + review approved (+ explicit human approval at red)" --force
gh label create "pr-state:not-approved"   --color "d73a4a" --description "Review verdict: CHANGES-REQUESTED" --force
```

Run this before the first `/pair-capability-publish-pr`. **Non-blocking**: if the labels are absent or the label API is unavailable, the flow reports the gap and continues — the label is only a view, and the required checks remain the merge authority.

### Publish the `pair-review` status on the head commit

```bash
# Register it pending at PR creation (merge is blocked from t0, even if the review crashes)
gh api "repos/$REPO/statuses/$HEAD_SHA" -X POST \
  -f state='pending' -f context='pair-review' \
  -f description='Review dispatched — merge blocked until the verdict lands'

# Publish the verdict (success | failure), mapped by review_check_conclusion
source .pair/knowledge/assets/pr-state.sh
STATE="$(review_check_conclusion "$VERDICT")"   # approved|tech-debt ⇒ success · changes-requested ⇒ failure
[ "$STATE" = pending ] && { echo "no decision yet — leaving the pending status in place"; exit 0; }
gh api "repos/$REPO/statuses/$HEAD_SHA" -X POST \
  -f state="$STATE" -f context='pair-review' \
  -f description="$(printf '%.140s' "$VERDICT_SUMMARY")" \
  -f target_url="$REVIEW_URL"
```

`review_check_conclusion` returns `pending` when the review produced no decision — the guard above is mandatory: never overwrite the pending status with a resolved one, so the required context stays unsatisfied and the merge stays blocked. (`description` is capped at 140 characters by the API; the full report lives in the native review that `target_url` points at.)

If the POST is refused (`403`/`404` — token without `repo:status`), enforcement degrades to **advisory**: the verdict is still recorded in the native review and the `pr-state:*` label is still computed, and the skill reports `pair-review: NOT PUBLISHED — advisory` instead of claiming the merge is blocked.

### `pair-explicit-approval` job (🔴 only, auto-passes below)

Reads the `risk:*` label only (D18, fail-safe red) and asserts a **human** approval — the pair review's own submission never satisfies it, and `dismiss_stale_reviews` keeps it from surviving a force-push. Two paths satisfy it: a **non-author human approving review** (primary, and the only one that is independent review), or, where the repository has a single human account, the **approval token** described in § [The solo-maintainer approval token](#the-solo-maintainer-approval-token-single-account-repositories).

Five properties are load-bearing and easy to get wrong; all five are encoded in the template below, and the first four were **verified on a live repository** (§ Verified on a throwaway repository).

1. **The job must run from a trusted ref.** This job is an **authorization control**, so its code must not come from the change it authorizes. On a `pull_request` event GitHub runs the **PR's own** version of the workflow file, and `actions/checkout` with the default ref checks out the PR's tree — so a PR could **tamper** with the job body or with the sourced `explicit_approval_required()` and make the required context report `success` with no human approval, i.e. **self-grant** the 🔴 gate. That is not theoretical: it was reproduced (a `risk:red` PR shipping a neutered `explicit_approval_required` published `pair-explicit-approval=success — tier red — explicit approval not required` on its own head). `pull_request_target` runs the **base** version of the workflow, and pinning the checkout to `github.event.pull_request.base.sha` makes the sourced assets base versions too. The pin matters for the review trigger as well: on `pull_request_review` the workflow _file_ comes from the default branch, but `GITHUB_REF` is `refs/pull/<n>/merge`, so a **default checkout there also lands on the PR's merged tree**. Distinguish this from workflows whose job body only _narrows_ what is tested — there tampering weakens a check; here it would remove an authorization control.
2. **The verdict must be pinned to the PR head commit.** Branch protection evaluates required contexts **on the head SHA**, and `$GITHUB_SHA` is _not_ that commit for either trigger — measured: `pull_request_target` ⇒ the base branch tip, `pull_request_review` ⇒ the ephemeral `refs/pull/<n>/merge` commit. A job that published against `$GITHUB_SHA` would report on a commit the PR's protection never reads, leaving a 🔴 PR blocked _after_ the human approves. The job therefore `POST`s a **commit status** pinned to `github.event.pull_request.head.sha`, which is deterministic and independent of any event-to-SHA association (that is why the workflow needs `statuses: write`). GitHub _does_ currently attach a run's own check-run to the PR head for both triggers (measured), but that association is incidental where this one is explicit.
3. **One producer per required context.** The job is therefore named `explicit-approval-gate`, **not** `pair-explicit-approval`: the required context is the commit status it posts, and giving a check-run the same name would leave two independent producers writing one context. The job's own check-run stays as unrequired, human-readable detail.
4. **Only the newest evaluation may publish.** Two label mutations seconds apart (e.g. `--remove-label risk:yellow --add-label risk:red`) fire two events, and without a concurrency guard a slower older run can overwrite the newer verdict — observed: a stale run re-published the previous tier's result _after_ the current one. A `concurrency` group with `cancel-in-progress` plus a **fresh label read** (the event payload's label list is a snapshot; the API's is current) makes the verdict of the last **completed** evaluation the one that stands. That group covers the **evaluation** events (push, label, review); comment runs are keyed out of it by comment id, because cancellation between a token and an unrelated "thanks!" is not a race between two verdicts on the same input — see the `concurrency:` block. Runs that never complete are property 5's job.
5. **An interrupted evaluation must leave the context blocking.** A job that publishes only at the end leaves the **previous** status standing when it dies mid-flight — and the previous status can be a `success` from a lower tier, so a 🟡 → 🔴 raise whose evaluation is cancelled (`cancel-in-progress`) or aborted (`set -euo pipefail` on a transient `gh` failure, or the base branch not yet carrying `tier-resolve.sh`/`pr-state.sh`) would silently keep the merge enabled at 🔴 with no human approval. Nothing required reports red in that state, because the job's own check-run is deliberately not a required context (property 3). The job therefore posts **`state=pending` on the head SHA as its very first step**, before resolving anything: an interrupted evaluation leaves a pending — i.e. merge-blocking — context, and only a completed one resolves it. Same pending-first pattern `pair-review` already uses. (An `if: ${{ failure() }}` publish step is weaker: it does not run on hard cancellation.)

```yaml
name: pair-explicit-approval
on:
  # `pull_request_target`, NOT `pull_request`: the workflow file and the sourced
  # assets must come from the BASE branch (property 1 above).
  pull_request_target:
    # `labeled`/`unlabeled` are REQUIRED: a tier raised mid-review (🟡 → 🔴) must
    # re-evaluate and re-block until a human approval is recorded.
    types: [opened, synchronize, reopened, labeled, unlabeled]
  pull_request_review:
    types: [submitted, dismissed]
  # The solo-maintainer token lives in a PR comment, so the gate must re-evaluate
  # when one is posted, edited or deleted — otherwise the token never reaches the
  # check. `edited`/`deleted` are what makes withdrawing a token effective.
  issue_comment:
    types: [created, edited, deleted]

# Only the NEWEST evaluation may publish (property 4): two label mutations seconds
# apart race, and a stale run must never overwrite the current verdict.
concurrency:
  # TWO GROUPS, not one. `concurrency` is evaluated at RUN level, BEFORE any job `if:`,
  # and GitHub cancels a group's PENDING run whenever a newer run queues into it — so
  # sharing one group with comment runs is unsafe in BOTH directions, and making comment
  # runs merely non-cancelling only fixes one of them: a token run that must not cancel
  # sits pending, and the next ordinary "thanks!" on the thread queues into the group and
  # DROPS it. It never executes, publishes nothing, and the standing status is the one
  # the earlier `synchronize` evaluation wrote — "needs a non-author human approval" —
  # with a valid token sitting unread on the PR. On a chatty thread every new comment
  # re-drops it. Keying a comment run by its comment id gives it a group of its own: it
  # neither cancels nor is cancelled, while an `edited`/`deleted` re-evaluation of the
  # SAME comment shares the key, so the newest state of that comment still wins.
  # Push/label/review runs stay in the shared `eval` group and keep cancelling each
  # other, which is property 4. (`issue_comment` carries `issue`, NOT `pull_request`.)
  group: pair-explicit-approval-${{ github.event.pull_request.number || github.event.issue.number }}-${{ github.event_name == 'issue_comment' && github.event.comment.id || 'eval' }}
  cancel-in-progress: true

# Least privilege. `statuses: write` is what lets the job pin its verdict to the PR
# head commit (property 2); nothing here ever checks out or executes PR code.
# PREREQUISITE, verify it in ordering step 4: the token path also reads
# `GET /repos/{owner}/{repo}/collaborators/{login}/permission`, which is NOT covered by
# any of the four permissions below — it sits on the repository collaborators surface
# and, for a classic PAT, needs `repo` + `read:org`. If that read 403s on your
# repository, add `administration: read` here; the job reports the failure as such
# instead of as "no token was posted" (`token_denied_desc`), so the log names it.
permissions:
  contents: read
  pull-requests: read
  issues: read # a PR conversation comment IS an issue comment (the token path)
  statuses: write

jobs:
  # NOT named `pair-explicit-approval` (property 3): the required context is the
  # head-pinned commit status this job posts, and one context = one producer.
  explicit-approval-gate:
    # `issue_comment` fires on plain issues too; only pull requests have a gate. And
    # an ordinary discussion comment must not spawn a run: unfiltered, every comment
    # on every PR (🟢 ones included) costs an API read plus a status rewrite. This
    # `if:` is a COST filter only — it runs after `concurrency`, which is why the
    # grouping is handled up there, not here. Only `created` is body-filtered — an
    # `edited`/`deleted` withdrawal no longer CONTAINS the command, and that is exactly
    # the event that must re-evaluate. The price of that exemption is stated rather
    # than hidden (§ Residual): editing or deleting ANY comment on ANY PR runs this job
    # in full, pending-first flip included.
    if: >-
      github.event_name != 'issue_comment' ||
      (github.event.issue.pull_request != null &&
       (github.event.action != 'created' ||
        contains(github.event.comment.body, '/approve')))
    runs-on: ubuntu-latest
    steps:
      # PENDING FIRST (property 5), before anything that can fail or be cancelled:
      # a run that dies later must not leave a previous `success` standing. No
      # checkout needed — this step resolves the head and writes the blocking
      # placeholder, nothing else. On `issue_comment` the payload carries `issue`,
      # NOT `pull_request`, so the three fields come from the API there (one read;
      # still no PR code is fetched or executed).
      - id: pr
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPO: ${{ github.repository }}
          PR: ${{ github.event.pull_request.number || github.event.issue.number }}
          PAYLOAD_HEAD: ${{ github.event.pull_request.head.sha }}
          PAYLOAD_BASE: ${{ github.event.pull_request.base.sha }}
          PAYLOAD_AUTHOR: ${{ github.event.pull_request.user.login }}
        run: |
          set -euo pipefail
          HEAD_SHA="$PAYLOAD_HEAD" BASE_SHA="$PAYLOAD_BASE" AUTHOR="$PAYLOAD_AUTHOR"
          if [ -z "$HEAD_SHA" ]; then
            PR_JSON="$(gh pr view "$PR" --repo "$REPO" --json headRefOid,baseRefOid,author)"
            HEAD_SHA="$(printf '%s' "$PR_JSON" | jq -r .headRefOid)"
            BASE_SHA="$(printf '%s' "$PR_JSON" | jq -r .baseRefOid)"
            AUTHOR="$(printf '%s' "$PR_JSON" | jq -r .author.login)"
          fi
          { echo "head=$HEAD_SHA"; echo "base=$BASE_SHA"; echo "author=$AUTHOR"; } >>"$GITHUB_OUTPUT"
          gh api "repos/$REPO/statuses/$HEAD_SHA" -X POST \
            -f state='pending' -f context='pair-explicit-approval' \
            -f description='evaluating tier + human approval on this head'
      - uses: actions/checkout@v4
        with:
          # TRUSTED REF — the base commit, never the PR head. This is what makes the
          # sourced functions untamperable from the pull request's side. The fallback
          # is the API-resolved BASE of the same PR (the `issue_comment` payload has
          # no `pull_request` object) — still never the head.
          ref: ${{ github.event.pull_request.base.sha || steps.pr.outputs.base }}
          persist-credentials: false
      - env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPO: ${{ github.repository }}
          PR: ${{ github.event.pull_request.number || github.event.issue.number }}
          PR_AUTHOR: ${{ steps.pr.outputs.author }}
          HEAD_SHA: ${{ steps.pr.outputs.head }}
          # The dedicated review identity's login, excluded from the human-approval
          # predicate. REQUIRED when `Review identity: bot-user` — that account types
          # as `user.type == "User"`, so the type clause does not exclude it and its
          # approval would otherwise satisfy this very gate. Empty/unset on a project
          # with no identity, or with an App one (excluded by type): the clause is then
          # inert, which is correct. See § Dedicated review identity.
          REVIEW_IDENTITY_LOGIN: ${{ vars.REVIEW_IDENTITY_LOGIN }}
          # OPT-IN, and only ever set on a repository that has DECLARED itself
          # single-human. Set (`true`) the PR author's own token counts — the whole
          # point on a one-person repo. Unset (the default, and every multi-human
          # repository) the token carries the same author exclusion the review path
          # carries, so a 🔴 PR can never be self-satisfied by its own author.
          SOLO_APPROVAL_TOKEN: ${{ vars.PAIR_SOLO_APPROVAL_TOKEN }}
        run: |
          set -euo pipefail
          source .pair/knowledge/assets/tier-resolve.sh   # tags only, no criteria
          source .pair/knowledge/assets/pr-state.sh
          # Labels read FRESH from the API (property 4), not from the event payload:
          # a payload snapshot is stale the moment a second label event lands.
          PR_LABELS="$(gh pr view "$PR" --repo "$REPO" --json labels --jq '[.labels[].name] | join(" ")')"
          TIER="$(resolve_tier "$PR_LABELS")"
          STATE=success
          DESC="tier $TIER — explicit approval not required"
          if explicit_approval_required "$TIER"; then
            # A HUMAN approval on the CURRENT head: exclude bots and the PR author.
            # The predicate is NOT written out here — it is `human_approval_jq_filter`
            # from the sourced pr-state.sh, so this job and the tests that verify it
            # read one text and cannot drift (it rejects non-APPROVED, another commit,
            # `user.type != "User"`, the author's own approval, and the dedicated review
            # identity by login — the clause that covers a bot USER account, which types
            # as "User" and the type clause therefore does NOT reject).
            # Use the REST reviews endpoint — it is the only one carrying BOTH the
            # account type and the reviewed commit. `gh pr view --json reviews` exposes
            # `author.login` and NO bot flag whatsoever, so filtering there on a
            # bot-exclusion field matches nothing and silently yields 0 approvals.
            # `--paginate` (no per_page cap): reviews accumulate over a PR's life, so
            # the approval can sit on page 2 — a single page would read it as zero and
            # block the PR forever. Aggregate by counting the paginated stream.
            APPROVALS="$(gh api --paginate "repos/$REPO/pulls/$PR/reviews" \
              --jq "$(human_approval_jq_filter)" | grep -c . || true)"
            if [ "${APPROVALS:-0}" -ge 1 ]; then
              DESC="explicit human approval recorded on the current head"
            else
              # FALLBACK ONLY (#398): the review path is queried FIRST and wins
              # wherever an approval exists. Where none has been submitted yet — the
              # state of EVERY 🔴 PR before its first review, on a ten-person repo as
              # much as a one-person one — this branch runs, so the comments query and
              # one permission read per candidate are paid there too. The token is the
              # alternative for a repository that cannot produce a second human, never
              # a replacement: it is explicit human confirmation, not independent
              # review.
              # Same discipline as above: the predicate is `human_token_approval_jq_filter`
              # from the sourced pr-state.sh, so job and tests read ONE text. It is
              # STAGE 1 of two: a comment whose HOST-ASSERTED actor is a human
              # (`user.type`), not an App (`performed_via_github_app`), whose
              # `author_association` is one of OWNER/MEMBER/COLLABORATOR, who is not
              # the PR author unless SOLO_APPROVAL_TOKEN opted this repository in, and
              # whose body carries `/approve <HEAD_SHA>` on a line of its own.
              # `--paginate`: on a long PR the token can sit past page 1.
              COMMENTS="$(gh api --paginate "repos/$REPO/issues/$PR/comments")"
              CANDIDATES="$(printf '%s' "$COMMENTS" |
                jq -r "$(human_token_approval_login_jq_filter)" | awk '!seen[$0]++')"
              APPROVER= DENIED=1
              # STAGE 2 — the AUTHORIZATION. `author_association` is a pre-filter, not
              # push access: GitHub's MEMBER means "member of the owning organization"
              # and says nothing about permission on THIS repository, so a read-only
              # member of a 500-person org reaches stage 1. Resolve it server-side.
              # A 404 ("not a collaborator", "not a user") is a definitive `none`. A
              # 403 / 5xx / rate limit is NOT an answer, and must not be read as one:
              # echoing `none` there would make a token that WAS posted and could not
              # be authorized publish the same description as "no token was posted",
              # telling the maintainer to do the thing they just did. The sentinel
              # `$TOKEN_PERMISSION_UNKNOWN` keeps the two states apart.
              gh_permission() {
                local err out
                err="$(mktemp)"
                if out="$(gh api "repos/$REPO/collaborators/$1/permission" --jq '.permission' 2>"$err")"; then
                  printf '%s' "${out:-none}"
                elif grep -q 'HTTP 404' "$err"; then
                  printf 'none'
                else
                  cat "$err" >&2
                  printf '%s' "$TOKEN_PERMISSION_UNKNOWN"
                fi
                rm -f "$err"
              }
              # Unquoted on purpose: GitHub logins are `[A-Za-z0-9-]`, never blank-separated.
              # shellcheck disable=SC2086
              APPROVER="$(token_approver_login gh_permission $CANDIDATES)" || DENIED=$?
              # THE FOURTH STATE — the stage-1 twin of the stage-2 collapse above.
              # With the opt-in unset (or set to anything that is not `true`), the PR
              # AUTHOR's own token is dropped by stage 1, so CANDIDATES is empty and
              # the exit code is 1: "nothing was posted", published to the one person
              # who did post it, on the only repository shape the token exists for.
              # Re-run stage 1 with the opt-in FORCED on and ask whether the author is
              # what the exclusion dropped; if so, name the variable in the status.
              if [ "$DENIED" -eq 1 ]; then
                FORCED="$(printf '%s' "$COMMENTS" |
                  SOLO_APPROVAL_TOKEN=true jq -r "$(human_token_approval_login_jq_filter)")"
                # shellcheck disable=SC2086
                if token_blocked_by_author_exclusion "$PR_AUTHOR" $FORCED; then DENIED=4; fi
              fi
              if [ -n "$APPROVER" ]; then
                # The audit trail: who confirmed, on which head, when — host fields only,
                # and only for the actor stage 2 authorized. The head is abbreviated so
                # the line fits the API's 140-character `description` cap even with a
                # 39-character login (the status itself is pinned to the full SHA).
                AUDIT="$(printf '%s' "$COMMENTS" |
                  jq -r "$(human_token_approval_actor_jq_filter)" |
                  grep "^$APPROVER approved head " | tail -1)"
                DESC="$AUDIT — confirmation, not independent review"
              else
                STATE=failure
                # ONE description per STATE, from the shipped text: "no token was
                # posted" (exit 1), "its author is not write-level" (2), "the
                # permission lookup could not answer" (3) and "the token is yours and
                # the single-human opt-in is not set" (4) are four different things to
                # tell the maintainer. `head -1` names the candidate the status talks
                # about.
                DESC="$(token_denied_desc "$DENIED" "$HEAD_SHA" "$(printf '%s' "$CANDIDATES" | head -1)")"
              fi
            fi
          fi
          # Pin the context to the PR head commit (property 2). Publish BEFORE failing
          # the job, so the required context always reports.
          gh api "repos/$REPO/statuses/$HEAD_SHA" -X POST \
            -f state="$STATE" -f context='pair-explicit-approval' \
            -f description="$(printf '%.140s' "$DESC")"
          [ "$STATE" = success ] || { echo "::error::$DESC"; exit 1; }
```

**Residual caveats of the trusted-ref form**, stated explicitly rather than assumed away:

- **Forks.** With `pull_request_target` the workflow runs in the **base** repository's context with a write-capable `GITHUB_TOKEN`, which is only safe because this job **never checks out or executes head-ref code** — the checkout is pinned to `base.sha` and no step runs anything from the PR. Never add a step here that builds, installs, or runs the PR's code; put that in the ordinary `pull_request` gate pipeline, which has a read-only token on forks. Conversely, a plain `pull_request` run from a fork gets a **read-only** token and could not `POST` the status at all — another reason for the target trigger.
- **Base-branch assets.** `tier-resolve.sh` and `pr-state.sh` are sourced from the base commit, so they must already exist on the base branch: the workflow is added and observed **before** protection is applied (ordering below), and a PR that only _introduces_ those assets cannot satisfy the context on its own.
- **If policy blocks `pull_request_target`**, pause setup. A PR can rewrite its own workflow even when the job inlines every check. Keep the trusted trigger for approval and follow the administrator instructions below.

### The solo-maintainer approval token (single-account repositories)

At 🔴 the primary path is a **non-author human approving review**, and GitHub rejects an approving review from the PR author. On a single-maintainer repository that path is not inconvenient, it is **impossible** — so before this token the only options were a second human account or dropping the context and keeping the 🔴 rule advisory. The token is the third: the maintainer posts, on the pull request,

```text
/approve <head-sha>
```

— the exact body [`solo_approval_token_body`](../../../assets/pr-state.sh) generates, e.g. `/approve $(gh pr view "$PR" --json headRefOid -q .headRefOid)`. The `issue_comment` trigger re-runs the job, which decides in **two stages that both have to pass**.

**Stage 1 — the comment.** Every field it decides on is one the **host** asserts:

| Field read | Why it is the host's, not the applier's |
| --- | --- |
| `.user.type == "User"` | GitHub sets the account type; a Bot or an Organization can never satisfy it (a comment body claiming to be a human changes nothing) |
| `.performed_via_github_app == null` | a comment an App posted **on a user's behalf** is attributed here, and is rejected — the human must post it themselves |
| `.author_association ∈ {OWNER, MEMBER, COLLABORATOR}` | a **pre-filter only** — anyone with read access can comment, so the ability to type is not the authorization. Nor is the association: `MEMBER` means "member of the organization that owns the repository" and says **nothing** about push access here, so a read-only member of a 500-person org passes this line. Stage 2 is what authorizes |
| `.user.login != <PR author>` | unless the repository opted in as single-human (below) — the review path carries this exclusion and the token must too, or any author on any repository self-satisfies 🔴 |
| `/approve <HEAD_SHA>` **on a line of its own, outside fenced regions and HTML comments** | the only thing taken from the body is the command and the head it names. The command must start the line with no leading whitespace: GitHub's "Quote reply" emits `> /approve <sha>`, and a whitespace-tolerant match would let a quoter — possibly declining in the same breath — approve the PR and be published as its approver. Indented code blocks and inline-backtick mentions are rejected by that same anchor. **Fenced** regions (triple-backtick or `~~~`) are not — a fence puts the command at column 0 of its own line — nor are **HTML comments**, which render as nothing at all; both are **stripped before** the anchor is applied, so a maintainer pasting the command in a fence to explain it (the shape this section itself uses, and the one GitHub's UI produces for a copyable command) does not approve the PR, and a token nobody can see never names an approver. The fence strip is line-anchored and rejoins with `""`: a bare backtick-parity split treated an inline ` ```gh``` ` span as a fence and manufactured the line boundary that made a mid-line mention count. Residual, stated rather than claimed away — this is a targeted strip, not a CommonMark parser: a fence indented four or more spaces is not recognised, though its content is indented too and the anchor rejects it anyway. `HEAD_SHA` is validated as `^[0-9a-f]{40}$` before it is concatenated into that regex |

**Stage 2 — the authorization.** For each candidate login the job reads `GET /repos/{owner}/{repo}/collaborators/{login}/permission` and requires `admin`, `maintain` or `write` (`token_approver_login` / `token_permission_sufficient` in the shipped asset). `read`, `triage`, `none` and an API error all fail. This — not the association — is what a read-only org member cannot pass.

That endpoint is **not** covered by the job's four `permissions:` entries — it sits on the repository collaborators surface (a classic PAT needs `repo` + `read:org`) — so verify it in **ordering step 4** before relying on the token path, and add `administration: read` if it 403s on your repository. A failure there is reported as a failure: `gh_permission` echoes the `$TOKEN_PERMISSION_UNKNOWN` sentinel rather than `none`, and the published description says `a token was posted but could not be authorized: permission lookup failed, see the run log` instead of `needs … /approve <sha> posted by a human maintainer`. Collapsing the two is what would tell a maintainer who has just posted a valid token to post one, with nothing on the PR to distinguish the states.

**The single-human opt-in.** Nothing in a comment payload says "this repository cannot produce a second human", so the repository declares it: set the repository variable `PAIR_SOLO_APPROVAL_TOKEN` to `true` (Settings → Secrets and variables → Actions → Variables), which the job threads in as `SOLO_APPROVAL_TOKEN`. The value is compared **case-insensitively**, whitespace ignored, because it is typed into a free-text box — `True` and `TRUE` opt in exactly like `true`. `1`, `yes` and `on` do **not**: only that one word is the declaration.

| `PAIR_SOLO_APPROVAL_TOKEN` | Who may satisfy 🔴 with a token |
| --- | --- |
| unset (**default**, every multi-human repository) | a **non-author** human with write-level permission. The PR author cannot self-approve — the failure the exclusion exists to prevent |
| `true` (any case; declared single-human) | any human with write-level permission, **including the PR author** — the entire point on a one-person repo |

**When the variable is not set and the author posts anyway** — the ordering trap this table would otherwise walk a solo maintainer into: they apply protection, open a 🔴 PR and post `/approve <head-sha>` before ever running `gh variable set PAIR_SOLO_APPROVAL_TOKEN`. Stage 1 drops their comment, so the candidate list is empty and the gate would report **"no token was posted"** to the one person who did post one. It does not: when the candidate list is empty the job re-runs stage 1 with the opt-in forced on (`token_blocked_by_author_exclusion`), and if the author's own token is what the exclusion dropped it publishes `risk:red — token posted by the PR author; set PAIR_SOLO_APPROVAL_TOKEN=true if this repo has one human`. The variable is named **on the pull request**, not only in ordering step 4.

Consequences that follow from that shape, all of them intentional:

- **A force-push voids it.** The new head is a different SHA and no comment names it, so the context goes back to `failure` — the same head-scoped semantics as a review-based approval. Re-apply the token on the new head.
- **A withdrawn token stops counting.** The job reads the comments **fresh** from the API on every evaluation, so an edited-away or deleted `/approve` line is simply no longer there. Only the current state of the current head counts. A quote-reply of a withdrawn token does not resurrect it: `>`-prefixed lines never matched.
- **The review path is queried first and wins wherever an approval exists.** That is NOT the same as costing a multi-human repository nothing: the token branch is reached whenever the reviews query returns zero, which is the state of **every** 🔴 PR before its first review — a ten-person repository pays the comments query and one permission read per candidate there too, and a non-author write-level human's token satisfies 🔴 on it, with no approving review recorded in the Reviews tab (see the opt-in table above, which states exactly that).
- **An ordinary comment _created_ spends no Actions minutes — an _edited_ or _deleted_ one runs the job in full.** The `if:` body-filters the `created` action on `/approve`, so ordinary discussion traffic is skipped and a skipped job is free. That filter deliberately does **not** cover `edited`/`deleted`, because a withdrawn token no longer contains the command and is precisely the event that must re-evaluate — so fixing a typo in an unrelated review comment, on any PR including a 🟢 one, runs the whole job: the pending-first step flips the required `pair-explicit-approval` context to `pending` (**merge-blocking**), and only the completed evaluation flips it back. If the intervening step dies (a transient `gh` 5xx, a base branch not yet carrying the assets, a cancelled runner), `set -euo pipefail` aborts and the PR is left blocked on a pending context until some other event fires — caused by a comment typo fix. Accepted, not hidden: the direction is fail-safe (blocked, never merged), any push/label/review event clears it, and narrowing the exemption would need per-comment state the payload does not carry. The `if:` also does not stop a run from being CREATED at all: `concurrency` is evaluated at run level, before any job condition, which is why a comment run is keyed into its own concurrency group (see the `concurrency:` block and § Residual).

**What it proves — and what it does not.** It is **explicit human confirmation, not independent review**. On a single-account repository there is no second pair of eyes, and this document does not pretend otherwise. What the token adds over an advisory rule is exactly three properties — **deliberateness** (a distinct, explicit act, not a reflex merge), an **audit trail** (who, when, on which head SHA — published in the status description), and **invalidation on change**. It is **not forgery-resistant** while the agent runs on the maintainer's own credentials: host-side the agent and the human are the same actor, so nothing server-side can tell them apart, and an agent holding that token could post the comment itself. That becomes achievable only with a dedicated agent identity ([#218](https://github.com/foomakers/pair/issues/218)) — see ADR-018 § Amendment (the adopting project's own decision record).

**Residual, stated rather than assumed away.** Comment traffic and `concurrency`: a job `if:` cannot prevent a run from being created, so a comment run enters the concurrency group before anything can skip it. Sharing one group with the evaluation runs breaks in **both** directions, and `cancel-in-progress: false` for comment events only fixes one: the comment run no longer kills an in-flight evaluation, but it is still **cancellABLE** — GitHub cancels a group's pending run whenever a newer run queues into it, so a `/approve` sitting pending behind a `synchronize` evaluation is dropped by the next ordinary "thanks!" ten seconds later. It never executes, publishes nothing, the newly queued run is skipped by the `if:`, and the standing status is the `synchronize` verdict — `needs a non-author human approval, or /approve <sha> posted by a human maintainer` — with a valid token unread on the PR, re-dropped by every further comment. Keying comment runs into their own group by `comment.id` removes both directions: such a run neither cancels nor is cancelled.

What remains after that is a **publication race**, and it is the fail-safe direction: a token run and a `synchronize` evaluation can now execute concurrently on the same head, and the later `POST` wins. If the evaluation read the comments before the token was posted, it can overwrite the token's `success` with a `failure`. The PR is then blocked, never wrongly merged, and it self-heals — editing the token comment (or any subsequent push, label or review event) re-evaluates, and that evaluation reads the token. The property traded away is the ordering guarantee the shared group gave; the property bought is that a token run always executes.

The pending-first property (5) resolves the head from the API on an `issue_comment` event; if that single read fails, the step aborts and the **previous** status stands. For a comment event the previous status is an earlier evaluation of the _same_ head, so the exposure is narrow — a token withdrawn while the re-evaluation dies leaves a `success` standing until the next event (any push, label change or review re-evaluates). A tier raise, the case property 5 exists for, arrives as a `labeled` event whose payload carries the head SHA, so it never depends on that read.

### Branch protection payload

Use the **`checks` form**, not the legacy `contexts` array: `contexts` accepts a status from _any_ source, while each `checks[]` entry may pin an `app_id` — which is what keeps a user/PAT-posted status from satisfying the authorization gate (see § What each context proves).

```bash
# The producer of `pair-explicit-approval` is the GitHub Actions app (the job posts the
# status with the default GITHUB_TOKEN). Resolve its id rather than hardcoding it:
ACTIONS_APP_ID="$(gh api /apps/github-actions --jq .id)"   # 15368 on github.com

gh api "repos/$REPO/branches/main/protection" -X PUT --input - <<JSON
{
  "required_status_checks": {
    "strict": false,
    "checks": [
      { "context": "base" },
      { "context": "secret-scan" },
      { "context": "pair-review" },
      { "context": "pair-explicit-approval", "app_id": $ACTIONS_APP_ID }
    ]
  },
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "required_approving_review_count": 0,
    "require_code_owner_reviews": true
  },
  "enforce_admins": false,
  "allow_force_pushes": false,
  "restrictions": null
}
JSON
```

`"enforce_admins": false` is **deliberate in this payload** — copy-paste as written. It is flipped to `true` only in ordering step 4 below, once one PR has actually merged through the rule; shipping `true` here walks straight into the "every PR blocked with no escape hatch" trap described in the next bullets.

- **`app_id` on `pair-explicit-approval` is the producer pin.** Without it (or with the legacy `contexts` array) the required context is satisfied by _whoever posts it last_, including `gh api …/statuses/$HEAD_SHA -f state=success -f context='pair-explicit-approval'` run with the agent's own token — the 🔴 human gate self-granted in one command. With the pin, only a status from the GitHub Actions app counts. `pair-review` is deliberately left **unpinned**: it is published by the agent's ordinary token, i.e. not by an app, so pinning it would make it unsatisfiable. That check is an anti-accident control, not an authorization control (§ What each context proves).
- **`require_code_owner_reviews: true` + a `CODEOWNERS` entry for `/.github/workflows/**`** is the companion that keeps a PR from shipping its own status-writing workflow. It bites only on PRs touching owned paths, and it needs a code owner **other than the author** to be effective — the same second-account prerequisite as 🔴 itself. Omit it (and accept the residual, recorded) on a single-maintainer repository.
- **`required_approving_review_count: 0` is explicit on purpose.** The approval authority is the tier-scoped `pair-explicit-approval` job, not a blanket host rule. Leaving the field unset lets an unstated API default decide, and a default of ≥1 would demand a human approving review on **every** PR — contradicting quality-model §4's 🟢 "self-merge once gate checks are green" row and making the tier-scoped job redundant.
- **`"strict": false`** — the branch does not have to be up to date with the base. With `strict: true` every base update rewrites the head, and `pair-review` is published **per head commit**, so each base update voids the verdict and demands a fresh agent review: churn bordering on livelock on a busy `main`. Enable `strict` only if the project accepts re-earning the review check on every base update (and pair with an auto-update bot).
- `dismiss_stale_reviews: true` invalidates a human approval after a force-push. It is belt-and-braces: `pair-explicit-approval` already pins the approval to the current head (`commit_id == HEAD_SHA`), so the 🔴 requirement is head-scoped even without it (edge case in [pr-states.md](pr-states.md)).
- `enforce_admins: true` removes the admin bypass — flip it on only **after** both contexts have been observed reporting on a real PR and one PR has merged through the rule (ordering below); a required context that never reports leaves every PR blocked with no escape hatch.
- Add the tier-scoped suite contexts (`unit`, `integration`, `e2e`) when the project runs them — on GitHub a job skipped via `if:` reports its required check as successful, so lower-tier PRs stay mergeable.

### Ordering: add the job, observe the contexts, then protect

Applying branch protection **before** the two contexts ever report makes every PR permanently unmergeable — a required context that has never reported stays pending forever, and `enforce_admins: true` removes the bypass. Apply in this order:

1. **Provision** the `pr-state:*` labels and add the `pair-explicit-approval` workflow to the repository (neither needs admin scope). The workflow must be on the **base** branch — that is where `pull_request_target` reads it from. If the flow is meant as an authorization control, apply the two companion settings now as well (workflow permissions → read-only, `CODEOWNERS` on `/.github/workflows/**`) — see § What each context proves.

   **Public repositories, including existing installations.** [GitHub blocks `pull_request_target` by default](https://github.blog/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2/). Before requiring the check, inspect `gh api --paginate "repos/$REPO/actions/policies"` and the details of each applicable active policy. If access is unavailable or you cannot confirm permission, stop and ask a repository administrator. Only an administrator can configure this [Actions policy](https://docs.github.com/en/rest/actions/policies#create-a-repository-actions-policy) (Administration write). Test it in a test repository first. Set `REPO` to `owner/repo` and match the workflow's actual path. If a policy already covers this path, review it before adding another.

   ```bash
   gh api "repos/$REPO/actions/policies" -X POST --input - <<'JSON'
   { "name": "pair-explicit-approval", "enforcement": "active",
     "conditions": { "workflow_path": { "include": [".github/workflows/pair-explicit-approval.yml"], "exclude": [] } },
     "rules": [{ "type": "restrict_action_events",
       "parameters": { "allowed_events": ["pull_request_target", "pull_request_review", "issue_comment"] } }] }
   JSON
   ```

   This is an allow list. Keep all three events so PR changes, reviews and approval comments each trigger a fresh verdict. Confirm the policy is active and applies to this workflow before continuing. Board sync uses a separate trigger and needs no exception.

2. **Observe at PR open** on a real PR — both contexts must appear on the **head commit**, which is the only commit protection evaluates:

   ```bash
   gh api "repos/$REPO/commits/$HEAD_SHA/status" --jq '.statuses[].context'
   # expect: pair-review  AND  pair-explicit-approval
   ```

3. **Observe the approval-time re-run** — this is the failure mode the head-pinned status exists for. Submit a review on that PR (any `pull_request_review` submission triggers the job), then re-run the same command and confirm the `pair-explicit-approval` context re-reports **on the same head SHA** with an updated timestamp. If it were left to the workflow run's own check, the re-run would land on the base branch's commit and the PR would stay blocked _after_ the human approval — the same "permanently unmergeable" trap, one step later. Also confirm the `pair-review` context still reflects the latest verdict on that head.
4. **Observe the token path** (only if the repository has a single human account) — declare it first, otherwise the author's own token is correctly refused. Then, on a `risk:red` PR, post `/approve <head-sha>` as the maintainer and confirm the context flips to `success` with the audit description; then force-push and confirm it returns to `failure` on the new head:

   ```bash
   # The single-human declaration. WITHOUT it the token still works, but only from a
   # non-author human — which a one-person repository does not have.
   gh variable set PAIR_SOLO_APPROVAL_TOKEN --repo "$REPO" --body true
   gh pr comment "$PR" --body "/approve $HEAD_SHA"
   gh api "repos/$REPO/commits/$HEAD_SHA/status" \
     --jq '.statuses[] | select(.context=="pair-explicit-approval") | "\(.state) — \(.description)"'
   ```

   On a **multi-human** repository leave the variable unset and confirm the opposite: the author's own `/approve` leaves the context `failure`, while the same comment from a second write-level human flips it to `success`.

   If you post the token **before** setting the variable, the description reads `token posted by the PR author; set PAIR_SOLO_APPROVAL_TOKEN=true if this repo has one human` — the gate names the missing declaration rather than telling you to post the token you just posted. Set the variable and re-post (or edit the comment, which re-triggers the job).

   **Verify the permission read the same time.** The token path calls the repository collaborators endpoint, which none of the job's four `permissions:` entries covers. If the description reads `a token was posted but could not be authorized: permission lookup failed`, the job's `GITHUB_TOKEN` cannot call it — add `administration: read` to the workflow's `permissions:` block and re-run. Check it directly with the same token before blaming the token itself:

   ```bash
   gh api "repos/$REPO/collaborators/$MAINTAINER/permission" --jq '.permission'
   # expect: admin | maintain | write   (403 here ⇒ the scope, not the token comment)
   ```

5. **Protect**: `PUT` the payload above with those contexts, keeping `enforce_admins: false`; flip it to `true` only after one PR has merged through the new rule.

**Second human account, or the token.** At 🔴 the job's primary path demands a **non-author** human approving review, and GitHub rejects an approving review from the PR author, so a **single-maintainer** repository cannot produce one. Such a repository has two honest options: add a second human reviewer account (which keeps _independent review_), or use the [solo-maintainer approval token](#the-solo-maintainer-approval-token-single-account-repositories) (which gives _explicit human confirmation_ and nothing more). Keeping the context out of the required list — the 🔴 rule advisory — remains the third, and is now the one to justify rather than the default. See [pr-states.md](pr-states.md) § Edge cases.

### Verified on a throwaway repository (2026-07-30)

The recipe above is not a design sketch: every branch of it was executed end-to-end on a disposable repository (labels → workflow → contexts observed → protection `PUT` with `enforce_admins: true` → one PR per tier). What the host actually did:

| Scenario | Merge attempt result (`gh pr merge --admin`) |
| --- | --- |
| 🟢, `pair-review` **pending** | blocked — `Required status check "pair-review" is pending.` |
| 🟢, `pair-review` **failure** (CHANGES-REQUESTED) | blocked — `Required status check "pair-review" is failing.` |
| 🟢, `pair-review` **success**, approval context success | **merged** (self-merge at 🟢 with `required_approving_review_count: 0`) |
| 🔴, no `pair-review` published at all | blocked — `2 of 2 required status checks have not succeeded: 1 expected and 1 failing.` (a never-reported context blocks exactly like a red one) |
| 🔴, no human approval | `pair-explicit-approval=failure`, merge blocked |
| 🟡 → 🔴 raise via `labeled`/`unlabeled` | context flipped `success` → `failure` within one run, merge re-blocked |
| review submitted (`pull_request_review`) | the context **re-reported on the same head SHA** (timestamp advanced) — the approval-time re-run lands where protection reads it |
| PR shipping a neutered `explicit_approval_required` **and** an `exit 0` in the job body | context still `failure`, merge still blocked — the base-pinned checkout ignores the PR's version. With the pre-fix `pull_request` + default-checkout form the same tamper published `pair-explicit-approval=success — tier red — explicit approval not required` |
| direct push to the protected branch | rejected — `Changes must be made through a pull request` |

Two things remain **unverified by construction** and stay documented rather than claimed: a _successful_ 🔴 path (it needs a second human account to approve — see below), and any fork-specific behaviour (the sandbox had no forks). The producer pin (`checks[].app_id`), the companion workflow-permission settings, the pending-first step and the **solo-maintainer token path** were added **after** that session and are likewise **not** in the table. The token's predicate is asserted offline against a committed comments fixture (`scripts/smoke-tests/fixtures/github-pr-comments.json`), and its live behaviour is re-verified the same durable way as everything else here — by running **ordering step 4** on the adopting repository.

**What this table is.** A **point-in-time observation** on a disposable repository, retained as prose: the sandbox was deleted, so no run URL, PR number or API dump is re-checkable, and the table is not evidence a reader can audit. It is re-verified the only durable way — by **re-running the ordering steps above on the adopting repository** (steps 2 and 3 reproduce the two rows that matter most: both contexts on the head SHA, and the approval-time re-run). Treat any row that contradicts what your own repository does as stale, not as authority.

### Degraded mode

Three independent degradations — each **reported**, never assumed away:

| What is refused | Effect | Reported as |
| --- | --- | --- |
| **Status publication** (`403`/`404` — token without `repo:status`) | the verdict lives only in the native review; nothing mechanical blocks the merge | `pair-review: NOT PUBLISHED — advisory` |
| **Label API** (no permission, labels absent) | the `pr-state:*` view is missing; the required checks stay the authority | `pr-state label: not applied` (non-blocking) |
| **Branch protection** (no admin token, or a host/plan lacking the API) | checks are published but nothing blocks the merge button | `/pair-capability-setup-gates`: `DEGRADED — enforcement advisory` |

For the last one, apply the same contexts manually — repository **Settings → Branches → Branch protection rules → Require status checks to pass** — and record the gap until then; `/pair-capability-setup-gates` reports it rather than pretending the flow is enforced.

## Related Resources

- **[PR state flow (gate ≠ review)](pr-states.md)** — the state model these checks enforce
- **[GitHub Projects Documentation](https://docs.github.com/en/issues/planning-and-tracking-with-projects)**
- **[GitHub Actions Documentation](https://docs.github.com/en/actions)**
- **[MCP GitHub Server Guide](https://github.com/github/github-mcp-server)**
