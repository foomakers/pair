---
name: pair-next
description: "Recommends the next skill to run by reading adoption files and PM tool state. Use at session start, when switching tasks, or whenever you need guidance on what to work on."
version: 0.7.0
author: Foomakers
---

# /pair-next — Project Navigator

Analyze project state and recommend the single most relevant next skill to invoke. Covers the full 53-skill catalog across all lifecycle phases.

## Arguments (optional)

`/pair-next` accepts **optional** arguments (`--root`, `--filter`, `--assignee`, `--status`) that SCOPE which backlog items it may select. With none, it behaves exactly as before — the whole backlog is in scope and it only recommends. This scoping is what makes `/pair-next` the parametrizable atom of automation.

| Argument   | Value                                          | Effect                                                          |
| ---------- | ---------------------------------------------- | -------------------------------------------------------------- |
| `--root`   | an issue id (epic or story)                    | Restrict selection to that issue's subtree in the PM hierarchy. |
| `--filter` | one label, or a comma-separated any-of list (e.g. `ui`, `risk:red`, `risk:green,risk:yellow`), or `*` | Restrict selection to issues carrying ANY listed label (exact string equality). `*` (US-576, `filter: *`) = every card in scope, untagged included — no label narrowing; `*` inside a list is refused. |
| `--assignee` | `@me` or a login                             | Restrict selection to issues assigned to that user (`@me` = the user the bound PM adapter is authenticated as — `workflow-facts.mjs whoami`; any other value is an opaque login). |
| `--status` | a comma-separated list of canonical macrostates (e.g. `Draft,Ready`) | Restrict selection to issues in ANY listed macrostate, resolved through the state mapping. Default: all open. |

The filters combine by intersection. The result is a recommendation for one next step.

### `--root <issue-id>` — subtree scope

Resolve the issue's descendants through the **PM-tool parent/child hierarchy** (sub-issues / parent links), never through title conventions. Selection is confined to that subtree — nothing outside it is ever proposed.

- **Epic root** → operate at epic level: plan / refine / develop the epic's children only.
- **Story root** → operate on that story: refine or develop it (and its tasks); never step outside it.

The root issue is itself a **first-class member** of the candidate set, alongside its transitive children; a scoped run is a **backlog-item query** over that set. The **item-selection rows (6–11)** of Step 3 and Step 4 **row 16** (`/pair-capability-grill`) run against the candidate set instead of the full backlog — so a Draft story root selects `/pair-process-refine-story` on itself, a Ready story root selects `/pair-process-implement` (or `/pair-process-plan-tasks`), and nothing outside the set is ever proposed. The project-wide detectors are **never** surfaced under a scope: Step 2 (fresh-project detection) and Step 4 rows 12–15 (gate / stack / debt / estimation config) answer whole-project questions — not "which item in this subtree" — so a scoped run does not emit them; if the candidate set yields no actionable item, the run exits cleanly (Step 0 item 5) rather than falling through to them. Step 3 rows 3–5 (`/pair-process-plan-initiatives`, `/pair-process-plan-epics`, `/pair-process-plan-stories`) are **structural planning-gap detectors evaluated root-relatively**, never fired by a subtree's mere absence of a higher layer: a **story root skips rows 3–5 entirely** and begins at row 6 (its planning layers already exist), while an **epic root keeps row 5 scoped to itself** — an epic with no user-story children selects `/pair-process-plan-stories` (the epic-root "plan its children" action) — and skips rows 3–4 (an epic contains no initiatives or epics). Under a `--filter`-only scope (no root) there is no subtree, so rows 3–5, like the other project-wide detectors, are not surfaced.

### `--filter <tag>` — generic tag match

Keep only candidate issues that carry ANY of the given labels. `--filter` takes **one label or a comma-separated any-of list** (`a,b` = carries `a` OR `b`) — there is no AND/OR/NOT grammar, and the comma is only a list separator (an AND is a classification tag that synthesises it, upstream); each element is matched literally against each issue's labels. **A single-label `--filter` behaves exactly as before.** An empty element, a duplicate, or an element that could become a command fragment (backtick, `$(`, control character, over 50 characters) **HALTs** naming the element. The tag is interpreted **GENERICALLY: `/pair-next` assigns NO meaning to any tag value.** `risk:red` is matched by exactly the same string-equality predicate as `team:ui` — there is no classification, tiering, or severity logic anywhere in this skill (D18). A namespaced-looking label such as `tag:ui` carries **no** namespace semantics either: the whole string (colon included) is one opaque label, matched entire — so `--filter tag:ui` selects issues labelled literally `tag:ui`, exactly as `--filter ui` selects issues labelled `ui`. A filter is a plain PM-tool label query, nothing more.

### Re-evaluation — selection is never cached

The scope is **stateless across steps**. Every run — and every step of a mode session — re-queries the PM tool and **re-evaluates** `--root` and `--filter` against the **current** board state. If an issue's tags change between steps (e.g. a review raises `risk:yellow` → `risk:red`), the next step's selection reflects the change immediately. `/pair-next` never reuses a selection computed in a previous step.

## Skill Catalog (53 skills)

The catalog is **derived from the installed corpus**: every skill directory under `.skills/` must appear here — 11 process + 38 capability + 3 workflow + `/pair-next` (the navigator skill) = 53. If an installed skill is missing from these tables (or a row names a skill that is not installed), the catalog has drifted: update the tables, the stated counts, and the cascade rows together.

### Process Skills (11)

| Skill              | Lifecycle Phase    | Description                                     |
| ------------------ | ------------------ | ----------------------------------------------- |
| `/pair-process-brainstorm`      | Discovery          | Structured discovery: interview, domain, tree   |
| `/pair-process-specify-prd`     | Induction          | Create or update Product Requirements Document  |
| `/pair-process-bootstrap`       | Induction          | Orchestrate full project setup                  |
| `/pair-process-plan-initiatives`| Strategic          | Create strategic initiatives from PRD           |
| `/pair-process-plan-epics`      | Strategic          | Break initiatives into epics                    |
| `/pair-process-plan-stories`    | Sprint Planning    | Break epics into user stories                   |
| `/pair-process-refine-story`    | Sprint Planning    | Refine story with AC and technical analysis     |
| `/pair-process-plan-tasks`      | Sprint Planning    | Break story into implementation tasks           |
| `/pair-process-implement`       | Sprint Execution   | Implement story tasks with TDD                  |
| `/pair-process-review`          | Sprint Execution   | Review PR through structured phases             |
| `/pair-process-fix`             | Sprint Execution   | Fix the findings of a review                    |

### Capability Skills (38)

| Skill                    | Category        | Description                                                                  |
| ------------------------ | --------------- | ---------------------------------------------------------------------------- |
| `/pair-capability-map-subdomains`        | Domain Modeling | Scoped DDD subdomain placement (+ Volatility)                                |
| `/pair-capability-map-contexts`          | Domain Modeling | Scoped DDD bounded-context placement + relationship assessment               |
| `/pair-capability-classify`              | Classification  | Apply the quality model → risk/cost matrix + tags (composed by refine-story, review) |
| `/pair-capability-grill`                 | Alignment       | Interview engine: explore a topic or sync on a story, one question at a time |
| `/pair-capability-supervise` | Supervision | Diagnose blocked workflows through supervisor MCP tools |
| `/pair-capability-record-decision`       | Decision        | Record ADR or ADL with adoption update                                       |
| `/pair-capability-checkpoint`            | Session State   | Write/resume story progress checkpoint (work survives context resets)        |
| `/pair-capability-align-pr`              | Delivery        | Align a clean PR worktree with its observed base using lease-protected publication |
| `/pair-capability-resolve-conflicts`     | Delivery        | Resolve listed base conflicts and publish the verified merge with a lease |
| `/pair-capability-publish-pr`            | Delivery        | Publish a story branch as a PR: gate, PR from template, tags, board state    |
| `/pair-capability-write-issue`           | PM Tool         | Create/update issues in adopted PM tool                                      |
| `/pair-capability-setup-pm`              | PM Tool         | Configure project management tool                                            |
| `/pair-capability-setup-harness`         | Configuration   | Configure an agent harness (pi, opencode, Claude Code) — resolve, verify fitness, provision |
| `/pair-capability-verify-quality`        | Quality         | Check quality gates against codebase                                         |
| `/pair-capability-verify-done`           | Quality         | Check Definition of Done criteria                                            |
| `/pair-capability-verify-adoption`       | Quality         | Check code against adoption files per scope                                  |
| `/pair-capability-assess-stack`          | Assessment      | Assess tech stack (lifecycle-spanning)                                       |
| `/pair-capability-assess-architecture`   | Assessment      | Assess architecture pattern                                                  |
| `/pair-capability-assess-testing`        | Assessment      | Assess testing strategy                                                      |
| `/pair-capability-assess-ai`             | Assessment      | Assess AI development tools                                                  |
| `/pair-capability-assess-methodology`    | Assessment      | Assess development methodology                                               |
| `/pair-capability-assess-pm`             | Assessment      | Assess project management tool                                               |
| `/pair-capability-assess-infrastructure` | Assessment      | Assess infrastructure strategy                                               |
| `/pair-capability-assess-observability`  | Assessment      | Assess observability strategy                                                |
| `/pair-capability-assess-security`       | Assessment      | Assess security posture (review verdict + one-shot audit)                    |
| `/pair-capability-assess-cost`           | Assessment      | Classify cost exposure (green/yellow/orange/red) at review — classify mode output-only; report mode writes one period cost-monitoring panel |
| `/pair-capability-assess-coupling`       | Assessment      | Assess coupling balance (strength × distance × volatility) — diff verdict + full audit |
| `/pair-capability-analyze-debt`          | Analysis        | Analyze technical debt with prioritization                                   |
| `/pair-capability-analyze-code-quality`  | Analysis        | Analyze code quality with metrics                                            |
| `/pair-capability-analyze-test-speed`    | Analysis        | Test/pre-push speed report: bottlenecks, causes, gains |
| `/pair-capability-analyze-test-prune`    | Analysis        | Test prune candidates report (mutation in a disposable worktree) |
| `/pair-capability-workflow` | Authoring | Create, configure and explain workflows from the validating grammar |
| `/pair-capability-analyze-workflow-runs` | Analysis        | Cost, time, passes, comparison and trend of workflow runs, from their telemetry |
| `/pair-capability-estimate`              | Planning        | Estimate story using adopted methodology                                     |
| `/pair-capability-setup-gates`           | Configuration   | Configure CI/CD quality gates                                                |
| `/pair-capability-manage-flags`          | Configuration   | Manage feature flag lifecycle                                                |
| `/pair-capability-design-manual-tests`   | Testing         | Generate manual test suite from project analysis                             |
| `/pair-capability-execute-manual-tests`  | Testing         | Execute manual test suite + generate report                                  |

### Workflow Skills (3)

Use the workflow skill to run or resume a named YAML workflow from an interactive session.

Invoke `/pair-workflow-run` directly to run a named YAML workflow in the session or resume a saved run by ID.

| Skill | Stage | Description |
| ----- | ----- | ----------- |
| `/red-spec` | 1 | Preparation: inventory, grouping, executable acceptance contract (witnesses + controls), test-only |
| `/red-verify` | 2 | Independent validation of the contract, all gaps in one answer, then the deterministic seal |
| `/implement-phase` | 3 | Initial implementation above the sealed contract, test-first; publishes the story's one PR |
| `/green-fix` | 3 | Remediation implementation inside fixScope above the seal; updates the PR |
| `/review-phase` | 4 | Independent final verification: custody, evidence, tier passes, stable findings, idempotent publication |
| `/contract-phase` | 0 | Ensure the template-derived machine contract (cache-by-hash via ensure-contract.mjs) |
| `/cycle` | — | In-session coordinator: drives one card through the whole cycle (or fix & review on a PR) from a Claude Code / Codex session, one stage per subagent |
| `/pair-workflow-fix-tdd-prepare` | fix-tdd 1 | One failing regression test per behavioural finding, tests only, sealed |
| `/pair-workflow-fix-tdd-validate` | fix-tdd 2 | Each prepared test must fail on the unfixed head |
| `/pair-workflow-run` | — | Run a named YAML workflow on a card or resume it by ID, with ordinary steps in subagents and interactive steps in the conversation |

### Navigator Skills (2)

The two bare, uncategorized entry points — every other skill lives under `process/`, `capability/` or `workflow/`.

| Skill    | Description                                                                              |
| -------- | ----------------------------------------------------------------------------------------- |
| `/pair-next`  | This skill — recommends the single most relevant next skill from project/PM-tool state    |

## Algorithm

Execute these checks **in order**. Stop at the first match.

### Step 0: Resolve Selection Scope (arguments)

Run this before every other step, on **every** invocation — the result is never carried over from a previous run or step.

0. **Use the explicit selection arguments** for root, filter, assignee and status.
1. **No arguments and no adoption selection** (every selection key `default`) → the candidate set is the full backlog; skip to Step 1.
2. **`--root <id>`** → resolve the issue via the PM tool.
   - **Root not found** (id does not resolve to an issue): **HALT** with a clear message (`root <id> not found`) and propose no action.
   - **Root resolves to a Done issue**: report that the root is already Done and exit; propose no work.
   - Otherwise: the candidate set is **the root issue itself plus its transitive children** through the PM-tool hierarchy (parent/child links). The root is a **first-class member** — a childless story or epic root yields a **one-issue** set, not an empty one — and is itself subject to the item-selection rows (a Draft story root → `/pair-process-refine-story`; a Ready story root → `/pair-process-implement` or `/pair-process-plan-tasks`). Later steps read this set instead of the full backlog.
3. **`--filter <tag>`** → narrow the candidate set to issues carrying ANY listed tag (a single tag is a list of one), using a plain string-equality label query (tag-agnostic — no tag value gets special treatment). **When `--root` is absent the candidate set defaults to the full backlog, which `--filter` then narrows**; when `--root` is present it narrows that subtree.
   - **`--assignee <login|@me>`** → keep issues assigned to that user. `@me` resolves through the bound PM adapter: `node .claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs whoami` → `{ login }`; a `{ halt }` (e.g. `not-implemented` naming `resolveUser` on a tracker with no user, such as `filesystem`) **HALTs** with that reason — never a silent unassigned scope, never a code-host CLI of your own.
   - **`--status <macrostates>`** → keep issues in ANY listed canonical macrostate, resolved through [Control-State Resolution](#control-state-resolution); `Draft` and `Ready` always resolve (on a board with no state mapped to `Ready` the procedure's DoR fallback decides, never a HALT); a value that is not one of the five canonical macrostates, or any other macrostate no board state maps, **HALTs** naming the value and the mapped set. Absent ⇒ all open.
4. **Several** → apply the intersection of every argument given: `subtree ∩ matching tags ∩ assignee ∩ macrostates`.
5. **Empty candidate set** — **zero issues** (e.g. `--filter` matches no issue): report `no matching issues` and exit cleanly — an empty result is normal, **not an error**. A childless `--root` (root with no children) is **one** issue, not empty: it flows into the cascade (see item 2). A **non-empty** set whose issues happen to be all non-actionable (e.g. all Done) is likewise not empty here — it falls through to the Step 5 fallback; actionability is decided in Steps 3–4, not by this emptiness check. Item 5's clean exit governs **backlog-item selection only**: a scoped run that finds no actionable item exits here and does **not** surface the project-wide config rows 12–15.

The resolved candidate set feeds the scoped Step 3 item-selection (rows 6–11) and Step 4 row 16 (`/pair-capability-grill`). Step 2 and rows 12–15 (project-wide) are not surfaced under a scope; rows 3–5 are evaluated **root-relatively** (epic root → row 5 only; story root → skipped) — see Step 3. A scope **presupposes an established project** (adoption files populated, a real backlog): on a fresh template project `--root`/`--filter` are never passed — Step 2 fresh-project detection governs and steers to `/pair-process-bootstrap`, so the Step 3 "all adoption files populated" premise always holds under a scope. Because Step 0 re-runs each time, a tag mutation between steps changes the selection on the next step automatically.

### Control-State Resolution

Run `node <this skill directory>/control-state.mjs resolve <project root> '<card JSON>'` for each candidate. The JSON carries `title`, `body`, and `boardState` from the PM item; the script reads that consuming project's `.pair/adoption/tech/way-of-working.md`. Use its `macrostate`, `readiness`, `outOfProcess`, and `warnings` verbatim for `--status`, rows 6–11, markers, and orchestration. For `--status`, run `node <this skill directory>/control-state.mjs status-filter <project root> '<comma-separated states>'` before selection. A nonzero exit HALTs with the script's diagnostic; never guess a state or select work after a load failure. This script is the executable authority shared with `pair run`; the rules below describe its behavior.

The ONE procedure that turns a backlog item into a **control state** (R2.5, D4). Its only inputs are the item's board-state literal, its body and the `## State Mapping` — nothing else. Decision logic speaks in **macrostates**, never board-state names; a **title is never a control signal** — it is read for exactly one thing, the Definition of Ready's presence check (is it a template placeholder?), and its wording, prefix or keywords never move an item between states.

1. **Map lookup (primary).** Read `## State Mapping` in [way-of-working.md](../../../.pair/adoption/tech/way-of-working.md); look the literal up case-insensitively → its macrostate. **Section absent (missing WoW)** → the canonical names are assumed (D21): the literal is a macrostate when it case-insensitively equals one of the five. Rules and examples: [canonical-states.md](../../../.pair/knowledge/guidelines/collaboration/project-management-tool/canonical-states.md).
2. **Unmapped ⇒ out-of-process.** A literal neither mapped nor canonical is **out-of-process** — "unmapped states allowed" (#202, Reading rule 4): report `outOfProcess` in one line (see Output Format), leave it out of every row, and carry on. **Not an error**, never a HALT, never proposed.
3. **Readiness (the Draft/Ready boundary only).** The mapped state is the **primary** signal: a literal that resolves to `Ready` is `Ready`. The DoR is the **fallback**, used only when the map gives no answer for the boundary — **no board state in the map resolves to `Ready`** (a board without a Ready column; with the section absent, a board whose own states give no `Ready`). Then evaluate the [Definition of Ready](../../../.pair/knowledge/guidelines/collaboration/project-management-tool/definition-of-ready-and-done.md) against the item's **body**: all criteria met ⇒ effectively `Ready`; otherwise `Draft`, and the report lists **every failing criterion by name** — never a blanket "not ready", never readiness guessed from a subset. The criteria — including the inline task-breakdown signal — are the canonical set from that document: **single source, no local variant** here.
4. **Conflicting signals.** The state says `Ready` but the DoR fails ⇒ print every returned `warnings` entry with the item id (see Output Format). The mapped state wins — the item stays `Ready` and the flag is a warning for visibility, never a block.

Everything downstream (rows 6–11, the tie-break) consumes the resolved macrostate and nothing earlier.

### Step 1: Read Adoption Files

Read the following files and classify each as **populated** or **template**:

| File                                                                                               | Template indicator                                        |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [.pair/adoption/product/PRD.md](../../../.pair/adoption/product/PRD.md)                               | Contains `[Product/feature name]` or `[Creation date]`    |
| [.pair/adoption/product/subdomain/README.md](../../../.pair/adoption/product/subdomain/README.md)     | Contains `[list here core subdomain]` or `[PROJECT_NAME]` |
| [.pair/adoption/tech/architecture.md](../../../.pair/adoption/tech/architecture.md)                   | Contains only placeholder headings with no real content   |
| [.pair/adoption/tech/tech-stack.md](../../../.pair/adoption/tech/tech-stack.md)                       | Contains only placeholder headings with no real content   |
| [.pair/adoption/tech/boundedcontext/README.md](../../../.pair/adoption/tech/boundedcontext/README.md) | Contains only placeholder headings with no real content   |
| [.pair/adoption/tech/way-of-working.md](../../../.pair/adoption/tech/way-of-working.md)               | No PM tool specified or only template text                |

**Template detection rule**: A file is a template if it contains square-bracket placeholders (e.g., `[Product/feature name]`) or if its substantive sections contain no project-specific content.

### Step 2: Cascade — Fresh Project Detection

| #   | Condition                                                 | Suggestion        | Rationale                        |
| --- | --------------------------------------------------------- | ----------------- | -------------------------------- |
| 1   | PRD.md is template                                        | `/pair-process-specify-prd`    | Product vision must come first   |
| 2   | PRD.md populated AND 3+ tech adoption files are templates | `/pair-process-bootstrap`      | Project needs foundational setup |

If any of the above matched, output the suggestion and stop.

> DDD domain mapping (`/pair-capability-map-subdomains`, `/pair-capability-map-contexts`) is a scoped capability, not a mandatory fresh-project step — it is invoked by `/pair-process-plan-initiatives`, `/pair-process-plan-epics`, `/pair-process-refine-story`, `/pair-process-plan-tasks`, or `/pair-process-bootstrap` when they touch a capability/context, not suggested directly here. Projects without DDD artifacts fall back to "system areas" gracefully — no HALT.

### Step 3: Cascade — Established Project Detection

All adoption files are populated. Query the PM tool to determine backlog state — **restricted to the candidate set resolved in Step 0** when `--root`/`--filter` are set (re-evaluated every run, never cached). This restriction is scoped to the **item-selection rows 6–11** (and Step 4 row 16): it includes row 6's open-PR detection — only PRs whose linked issue is inside the candidate set count — so a PR for an issue outside the subtree/filter is **never** surfaced as `/pair-process-review`, preserving the guarantee that nothing outside the scope is ever selected. Rows 3–5 (`/pair-process-plan-initiatives`, `/pair-process-plan-epics`, `/pair-process-plan-stories`) are **structural planning-gap detectors**, not item selectors, and under `--root` are **evaluated root-relatively** — never fired by a subtree's mere structural absence of a higher layer:

- **Story root** → rows 3–5 are **skipped**; the cascade begins at row 6 (the story's initiative/epic/story layers already exist, and its candidate set holds no initiatives or epics to plan).
- **Epic root** → rows 3–4 are skipped (an epic contains no initiatives or epics); **row 5 is kept, scoped to the root epic** — if it has no user-story children, select `/pair-process-plan-stories`. This is the epic-root "plan its children" action.
- **`--filter`-only (no root)** → there is no subtree; rows 3–5, being project-wide structural detectors, are not surfaced (a scoped run is a backlog-item query).

Rows 12–15 are likewise project-wide and not surfaced under a scope; when the candidate set yields no actionable item, Step 0 item 5's clean exit governs (see Step 0).

**PM tool discovery**: Read [.pair/adoption/tech/way-of-working.md](../../../.pair/adoption/tech/way-of-working.md) to identify the PM tool (GitHub Projects, Jira, Linear, etc.) and access method.

**Code host discovery**: **row 6's open-PR detection queries the code host, not the PM tool** — a PR read is a code-host operation. Resolve `code-host` from way-of-working.md → `## Git Workflow`; **absent ⇒ the code host is the PM tool**, so a single-tool project queries one tool exactly as before. When the two differ, match each open PR to its backlog item through the `Refs: <issue-id>` cross-link in the PR body (that is how "the PR's linked issue" is determined for the candidate-set restriction), while every item/state read below stays on the PM tool. Resolution + routing table: [way-of-working / PM-tool + code-host resolution](../../../.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/way-of-working-pm-resolution.md).

**State resolution**: The conditions below refer to canonical **macrostates** (`Draft`, `Ready`, `In Progress`, `Review`, `Done`), never board-specific labels. Resolve every item through [Control-State Resolution](#control-state-resolution) — the map lookup, the DoR fallback for a board with no Ready state, the out-of-process report for an unmapped state and the conflict flag live there, once; this step only consumes the result.

| #   | Condition                                                        | Suggestion          | Rationale                                   |
| --- | ---------------------------------------------------------------- | ------------------- | ------------------------------------------- |
| 3   | No initiatives or epics exist in PM tool                         | `/pair-process-plan-initiatives` | Strategic planning needed                   |
| 4   | Initiatives exist but no epics                                   | `/pair-process-plan-epics`       | Epic decomposition needed                   |
| 5   | Epics exist but no user stories (under a `--root <epic>` scope this is evaluated **root-relatively** — the root epic's own story children, not the whole board; see the Step 3 header) | `/pair-process-plan-stories`     | Story breakdown needed                      |
| 6   | Open pull requests, or items resolve to macrostate `Review`       | `/pair-process-review`           | Code review pending — closest to delivery   |
| 7   | A story resolves to macrostate `In Progress` AND its checkpoint file exists (`.pair/working/checkpoints/<story-id>.md`) | `/pair-capability-checkpoint` | Resume interrupted work (`$mode: resume`) before re-analysis |
| 8   | A story resolves to macrostate `In Progress` but has NO checkpoint file | `/pair-process-implement`   | Continue the in-progress work — `/pair-process-implement` re-derives state from scratch when no checkpoint exists |
| 9   | Stories resolve to macrostate `Ready` AND a task breakdown exists | `/pair-process-implement`        | Work is ready to start                      |
| 10  | Stories resolve to macrostate `Ready` but have NO task breakdown  | `/pair-process-plan-tasks`       | Tasks must be created before implementation |
| 11  | Stories resolve to macrostate `Draft` (missing acceptance criteria, or failing the Definition of Ready through Control-State Resolution) | `/pair-process-refine-story` | Stories need refinement before work |

**Tie-break**: on a real backlog several of rows 6–11 can hold at once (e.g. Draft stories AND an open PR). Row order resolves this — rows are sorted by delivery proximity (`/pair-process-review` > `/pair-capability-checkpoint` > `/pair-process-implement` > `/pair-process-plan-tasks` > `/pair-process-refine-story`): evaluate top-to-bottom, stop at the first match. For a single item the distinguishing predicates (macrostate, checkpoint file present/absent, task breakdown present/absent) make rows 7–11 mutually exclusive; across items, row order decides. Every `In Progress` story matches row 7 or row 8 — the fallback (Step 5) is never reached for active work.

### Step 4: Capability Skill Suggestions

If no process skill matched in Steps 2-3, check for capability skill opportunities (same rule: evaluate in order, stop at the first match). These rows propose capabilities that are **not steps**:

| #   | Condition                                                                | Suggestion           | Rationale                                      |
| --- | ------------------------------------------------------------------------ | -------------------- | ---------------------------------------------- |
| 12  | Quality gate not configured (no Quality Gates section in way-of-working) | `/pair-capability-setup-gates`       | Quality gates should be established             |
| 13  | Tech stack has unlisted dependencies detected                            | `/pair-capability-assess-stack`      | Stack registry needs updating                   |
| 14  | Technical debt flags present (TODO/FIXME/HACK comments detected)         | `/pair-capability-analyze-debt`      | Debt should be cataloged and prioritized        |
| 15  | No estimation methodology adopted in way-of-working                      | `/pair-capability-estimate`          | Estimation process should be established        |
| 16  | A backlog item carries open questions or unclear scope (question markers, conflicting comments) that block planning — **restricted to the Step-0 candidate set when `--root`/`--filter` are set** (an out-of-scope item is never surfaced, same as row 6) | `/pair-capability-grill` | Structured one-question-at-a-time alignment before planning |

### Step 5: Fallback

If no condition matched in Steps 2-4:

> All adoption files are populated and no actionable backlog items detected.
> Consider: starting a new iteration with `/pair-process-plan-stories`, or running `/pair-process-review`
> to check for open items.

## Output Format

Present results as:

```text
PROJECT STATE:
├── PRD: [populated | template]
├── Bootstrap: [complete | incomplete — N/M adoption files populated]
├── Subdomains: [populated | template]
├── Bounded Contexts: [populated | template]
├── PM Tool: [tool name | not configured]
├── Scope: [full backlog | root #ID (subtree) | filter <tag[,tag…]> | assignee <login> | status <macrostates> | any intersection of them], each value with its source (argument | adoption | default)
├── Control state: [per item: macrostate, and how it resolved — state mapping | canonical name | DoR fallback]
└── Backlog: [summary of current items — within scope; out-of-process items counted apart]

RECOMMENDATION: /skill-name
REASON: [one-line explanation]
```

When `--root`/`--filter` yield no work, replace the recommendation with the corresponding Step 0 outcome (`root <id> not found` → HALT; `root <id> is Done` → exit; `no matching issues` → clean exit).

Control-State Resolution reports, each on its own line after the recommendation:

```text
OUT-OF-PROCESS: #<id> — board state "<literal>" is unmapped (not an error; ignored for pair semantics)
CONFLICT: #<id> — state says Ready, DoR fails: <failing criterion>, <failing criterion>
```

Then ask: "Shall I run `/skill-name`?"

## Graceful Degradation

See [graceful degradation](../../../.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/graceful-degradation.md) (PM tool not accessible → skip Step 3, recommend from adoption files only; adoption files missing → suggest `/pair-process-bootstrap` as the entry point) for the standard scenarios. Additional cases:

- **Argument edge cases** (see Step 0): `--root` not found → HALT, no action; `--root` resolves to a Done issue → report and exit; `--filter` (or the subtree) matches nothing → report `no matching issues` and exit cleanly (an empty result is not an error).
- If a suggested skill is not installed, tell the user which skill is needed and where to find it.
- If way-of-working.md has no `## State Mapping` section, canonical macrostate names are assumed (D21) and the DoR fallback stays active — this is the zero-configuration default, not a degradation.
- If way-of-working.md declares no `code-host`, the code host is the PM tool — likewise the zero-configuration default, not a degradation. If a **declared** code host is unreachable, skip row 6's open-PR detection (say so) and evaluate the remaining rows from PM-tool state; never HALT a read-only recommendation over it.
- If a board can't distinguish `Draft` from `Ready` (no dedicated Ready column), Control-State Resolution's DoR fallback decides rather than row 11's condition being unresolvable.

## Notes

- `/pair-next` is read-only. It inspects project and tracker state and asks before invoking the recommended skill.
- Row order encodes the tie-break (delivery proximity) — see the **Tie-break** note under the Step 3 table.
- Re-run `/pair-next` after completing any skill to get an updated recommendation.
- **Full catalog coverage**: nearly all of the 53 skills can be suggested — process skills via the cascading checks (Steps 2-3), capability skills via targeted checks (row 7 `/pair-capability-checkpoint`, rows 12-16 including `/pair-capability-grill`) or process-skill composition. Delivery workflows invoke `/pair-capability-align-pr` and, when opted in, `/pair-capability-resolve-conflicts`. The cascade skips both. `/pair-capability-publish-pr` will be reachable via `/pair-process-implement` once wired (not yet composed), so `/pair-next` cannot surface it today. `/pair-process-brainstorm` is a human-initiated discovery entry point — it opens a theme the backlog does not yet contain, which no board-state condition can detect — so it is catalogued here but never suggested by the cascade. `/analyze-delivery-metrics` is the same shape for the same reason: a retro/period report is wanted on a cadence the board does not express, so it is catalogued and reachable on demand, never cascade-suggested.
