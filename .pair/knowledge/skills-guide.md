# Agent Skills Guide

## Overview

Agent Skills are structured, composable instructions that AI coding agents follow to perform development tasks. They follow the [Agent Skills](https://agentskills.io) open standard, supported by Claude Code, Cursor, VS Code Copilot, and OpenAI Codex.

Skills provide idempotency, composability, and graceful degradation.

## Quick Start

Run `/pair-next` at the start of every session. It reads project adoption files and PM tool state, then recommends the most relevant skill to invoke.

## Skill Types

| Type | Count | Purpose |
|------|-------|---------|
| **Process** | 11 | Lifecycle phases — orchestrate capability skills |
| **Capability** | 37 | Atomic units — perform a single focused operation |
| **Workflow** | 3 | Run a named YAML workflow inside the current session |

Process skills compose capability skills. Capability skills are independently invocable. Total: 52 (11 process + 37 capability + 3 workflow + 1 navigator).

## Full Catalog

### Process Skills (11)

| Skill | How-To | Phase | Description |
|-------|--------|-------|-------------|
| `/pair-process-brainstorm` | — | Discovery | Structured discovery (interview → domain → tree) into a Draft backlog tree |
| `/pair-process-specify-prd` | 01 | Induction | Create/update PRD |
| `/pair-process-bootstrap` | 02 | Induction | Full project setup |
| `/pair-process-plan-initiatives` | 03 | Strategic | Create and prioritize initiatives |
| `/pair-process-plan-epics` | 06 | Strategic | Break initiatives into epics |
| `/pair-process-plan-stories` | 07 | Iteration | Break epics into user stories |
| `/pair-process-refine-story` | 08 | Iteration | Refine stories with AC + technical analysis |
| `/pair-process-plan-tasks` | 09 | Iteration | Break stories into tasks |
| `/pair-process-implement` | 10 | Execution | Implement tasks with TDD |
| `/pair-process-review` | 11 | Review | Code review with merge flow |
| `/pair-process-fix` | — | Review | Fix the findings of a review (run by the `fix` workflow step) |

> `/pair-process-brainstorm` carries no numbered how-to guide (`—` above): it is a discovery entry point that runs *before* guide 01, and its `SKILL.md` is the canonical reference for its three phases.
>
> How-to guides 04 and 05 (subdomain/bounded-context definition) were removed — domain modeling is referenced inline by each real caller's own how-to (02, 03, 06, 09; 08 planned — #242). See [Domain Modeling Skills](#domain-modeling-skills-2) below and [Migration Notes](#migration-notes).

### Capability Skills (37)

#### Workflow Authoring (1)

| Skill | Scope |
|-------|-------|
| `/pair-capability-workflow` | Create, configure and explain workflows from the validating grammar |

#### Domain Modeling Skills (2)

| Skill | Scope |
|-------|-------|
| `/pair-capability-map-subdomains` | DDD subdomain placement (core/supporting/generic + Volatility), scoped to caller's touched items |
| `/pair-capability-map-contexts` | DDD bounded-context placement + per-relationship strength/distance/volatility assessment, scoped to caller's touched items |

Reclassified from process to capability (D24) — see [Callers Matrix](#callers-matrix-scoped-capabilities) and [Migration Notes](#migration-notes).

#### Assessment Skills (11)

| Skill | Scope |
|-------|-------|
| `/pair-capability-assess-stack` | Tech stack evaluation + dependency validation |
| `/pair-capability-assess-architecture` | Architecture pattern selection |
| `/pair-capability-assess-methodology` | Development methodology selection |
| `/pair-capability-assess-pm` | PM tool selection |
| `/pair-capability-assess-testing` | Testing strategy evaluation |
| `/pair-capability-assess-infrastructure` | Infrastructure strategy evaluation |
| `/pair-capability-assess-observability` | Observability strategy evaluation |
| `/pair-capability-assess-ai` | AI development tools evaluation |
| `/pair-capability-assess-security` | Security posture — review verdict (`$mode: review`, composed by `/pair-process-review`) + one-shot OWASP Top 10 audit (`$mode: audit`). Unlike the 8 above, not purely output-only — writes its own audit report (D14 exception); never scans for secrets, that's the deterministic CI layer `/pair-capability-setup-gates` provisions (D24) |
| `/pair-capability-assess-cost` | Cost exposure — chromatic class (`cost:green\|yellow\|orange\|red`) from the diff/story against the [cost-signal catalog](guidelines/quality-assurance/cost-assessment.md) (general + AWS-first, other providers via adoption links). `$mode: classify` is output-only: feeds `/pair-capability-classify`'s cost dimension, writes nothing, blocks nothing. `$mode: report` monitors a period's merged PRs (refinement-time predicted class vs. real signals, drift flagged, deploy-match when telemetry exists) and writes one period-keyed panel under `.pair/working/reports/cost/` per the [report-panel convention](guidelines/collaboration/working-area.md) |
| `/pair-capability-assess-coupling` | Coupling balance — three-dimensional model (integration strength × socio-technical distance × volatility + balance rule) from the [coupling-balance guideline](guidelines/architecture/design-patterns/coupling-balance.md). `$scope: diff` feeds the review Architecture verdict (never blocks); `$scope: full` audits the codebase, flags only unbalanced+volatile integrations, writes a report and hands findings to `/pair-capability-write-issue` for tech-debt. Reads real integration points, never structure alone |

#### Classification Skills (1)

Applies the [quality model](guidelines/quality-assurance/quality-model.md) (owns no criteria) to produce the objective classification matrix consumed downstream.

| Skill | Scope |
|-------|-------|
| `/pair-capability-classify` | Risk/cost matrix from the quality model (KB default + `tech/risk-matrix.md` delta) — story context in refinement, diff in review (confirm-or-raise, never lower); adoption-gated chromatic tag projection. Composed by `/pair-process-refine-story` and `/pair-process-review` |

#### Analysis Skills (3)

Analyze + **report only** — never block, propose no adoption decision (verb: `analyze-*`, distinct from `assess-*`).

| Skill | Scope |
|-------|-------|
| `/pair-capability-analyze-debt` | Technical debt detection + prioritization (report-only) |
| `/pair-capability-analyze-code-quality` | Code quality metrics — complexity, size, coverage, maintainability (report-only) |
| `/pair-capability-analyze-test-speed` | Test and pre-push speed — measure, profile, rank bottlenecks, classify causes; asks before opening a card (report-only) |
| `/pair-capability-analyze-test-prune` | Test prune candidates — baseline, mutation in a disposable worktree, U1–U8, protections, waves; asks before opening a card (report-only) |
| `/pair-capability-analyze-workflow-runs` | Cost, time, passes, comparison and trend of workflow runs from their telemetry — a deterministic script computes every number with its origin (read-only) |

#### Verification Skills (3)

| Skill | Scope |
|-------|-------|
| `/pair-capability-verify-quality` | Quality gate checking |
| `/pair-capability-verify-done` | Definition of Done checking |
| `/pair-capability-verify-adoption` | Adoption compliance checking |

#### Operational Skills (7)

| Skill | Scope |
|-------|-------|
| `/pair-capability-record-decision` | ADR/ADL creation + adoption update |
| `/pair-capability-write-issue` | PM tool issue creation/update |
| `/pair-capability-estimate` | Story estimation |
| `/pair-capability-setup-gates` | CI/CD quality gate configuration |
| `/pair-capability-setup-pm` | PM tool configuration |
| `/pair-capability-setup-harness` | Agent harness configuration (pi, opencode, Claude Code) — resolve, verify fitness, provision, idempotent |
| `/pair-capability-manage-flags` | Feature flag lifecycle management |

#### Testing Skills (2)

| Skill | Scope |
|-------|-------|
| `/pair-capability-design-manual-tests` | Manual test suite generation from project analysis |
| `/pair-capability-execute-manual-tests` | Manual test suite execution + report generation |

#### State and Handoff Skills (1)

| Skill | Scope |
|-------|-------|
| `/pair-capability-checkpoint` | Write/resume story progress checkpoint (work survives context resets) |

#### Delivery Skills (2)

| Skill | Scope |
|-------|-------|
| `/pair-capability-align-pr` | Align a clean PR worktree with its observed base using lease-protected publication |
| `/pair-capability-publish-pr` | Publish a story branch as a PR: gate, PR from template (conditional sections), tag copy, ready-for-review, board state |

#### Discovery Skills (1)

| Skill | Scope |
|-------|-------|
| `/pair-capability-grill` | Reusable interview engine (interview / sync modes), write-free |

#### Workflow Supervision (1)

| Skill | Scope |
|-------|-------|
| `/pair-capability-supervise` | Diagnose a blocked workflow and respond through supervisor MCP tools |

### Workflow Skills (3)

Use the workflow skills to run or resume a named YAML workflow from an interactive session, and for the optional `fix-tdd` include of a `fix` step.

| Skill | Stage | Description |
|-------|-------|-------------|
| `/pair-workflow-fix-tdd-prepare` | fix-tdd 1 preparation | One failing regression test per behavioural review finding, tests only, committed; records the sha256 seal at `.pair/working/fix-tdd-seal.json`; non-testable findings listed |
| `/pair-workflow-fix-tdd-validate` | fix-tdd 2 validation | Each prepared test must fail on the unfixed head; a passing test fails the step with its id; tests green at base fail the step |
| `/pair-workflow-run` | runner | Run a named YAML workflow on a card or resume it by ID, with interactive steps in the conversation |

## Directory Structure

```text
.skills/
├── process/              # Lifecycle phase skills
│   ├── brainstorm/       # 3-phase structured discovery
│   ├── specify-prd/
│   ├── bootstrap/
│   ├── plan-initiatives/
│   ├── plan-epics/
│   ├── plan-stories/
│   ├── refine-story/
│   ├── plan-tasks/
│   ├── implement/
│   └── review/
├── capability/           # Atomic operation skills
│   ├── map-subdomains/   # scoped DDD subdomain placement
│   ├── map-contexts/     # scoped DDD bounded-context placement
│   ├── classify/         # quality-model classification matrix + tag projection
│   ├── assess-*/         # 8 assessment skills
│   ├── verify-*/         # 3 verification skills
│   ├── design-manual-tests/
│   ├── execute-manual-tests/
│   ├── record-decision/
│   ├── write-issue/
│   ├── estimate/
│   ├── setup-gates/
│   ├── setup-pm/
│   ├── setup-harness/
│   ├── analyze-debt/          # report-only
│   ├── analyze-code-quality/  # report-only
│   ├── analyze-test-speed/    # report-only
│   ├── analyze-test-prune/    # report-only
│   ├── analyze-workflow-runs/ # read-only, numbers from its script
│   ├── checkpoint/
│   ├── align-pr/
│   ├── publish-pr/
│   ├── manage-flags/
│   └── grill/
└── next/                 # Navigator skill
    └── SKILL.md
```

Each skill directory contains a `SKILL.md` file with YAML frontmatter (`name` + `description`) and a structured algorithm using the **check → skip → act → verify** pattern.

## Composition Pattern

### Provider contract

Use the [inventory](#capability-slot-inventory) to find the call and its built-in entry point. The slot owner declares the contract. A capability provider maps slots to installed entry points. Each candidate skill or adapter declares the contract it implements. The declarations below describe the composition convention for maintainers.

| Field | Slot declaration | Entry-point declaration |
| --- | --- | --- |
| Identity | `slot` is the process-qualified ID from the inventory. `defaultEntryPoint` identifies the built-in skill. | `slot` matches the slot ID. `entryPoint` identifies the installed skill or adapter. |
| Version | `contractVersion` is the exact version the caller expects. | `contractVersions` lists the exact versions supported. A skill's release version is separate. |
| Inputs | `inputs` lists the names and shapes guaranteed by the caller for this slot. | `inputs` lists the names and shapes the entry point requires at its boundary. |
| Outputs | `outputs` lists the names and shapes required on every successful return. | `outputs` lists the names and shapes the entry point guarantees. |
| Failure | `failure: stop` requires the caller to stop on provider failure or invalid output. `onAbsent` describes the existing caller behavior when its built-in is absent. | `failure: stop` requires the entry point to report inability to fulfill the contract as a failure. A local adapter propagates failures and validates the data it maps. |

Use the installed entry-point identity resolved by the enabled harness. Pair's built-in IDs in the inventory are canonical dataset names, such as `assess-coupling`. Pair's distribution maps them to installed names, such as `pair-capability-assess-coupling`. Apply that mapping to the harness-confirmed Pair entry, including a qualified marketplace alias if the harness exposes one for the same entry. Keep other plugins' qualified identities intact, even when their skill names match. For review coupling, provide the versioned declaration in `capability-provider.json` beside the installed entry point.

Resolve each slot using the first binding declared for it in this order.

1. Explicit invocation override.
2. Explicit entry in the selected named map.
3. Project per-slot override.
4. Shipped `default` entry from the [capability inventory](#capability-slot-inventory).

A map contributes a binding only for slots it explicitly lists. Without a selected map, skip that step. [#811](https://github.com/foomakers/pair/issues/811) covers selecting named YAML maps.

Compare declarations before invoking a candidate:

1. Resolve the specified provider to a unique installed entry point and verify that it declares the exact slot and requested entry-point identity.
2. Confirm that the provider supports the slot's `contractVersion`. Compare the port names and shapes for that version. Each required entry-point input must be available from the caller. Each required slot output must be guaranteed by the provider. The caller needs evidence for every required field, including constraints such as scope, provenance and write behavior.
3. Confirm that the provider follows the declared failure semantics. A local adapter may translate inputs and normalize outputs at its own boundary. Evaluate its declaration and its mapping together.

If the shipped default wins and its built-in entry point is absent, apply the slot's documented absence behavior. Reject an unknown slot, missing installed entry point, ambiguous declaration or incompatible explicit selection before invocation. Report the slot, provider, mismatch and remedy. After invocation, a provider failure or missing or invalid required output stops advancement through the slot. Apply these rules equally to the built-in and an explicit provider once invoked.

### Capability provider configuration

Review coupling reads the project per-slot binding from `.pair/adoption/tech/capability-bindings.json` when the invocation omits `$coupling-provider`.

```json
{
  "bindings": {
    "review.assess-coupling": { "entryPoint": "local-coupling-adapter" }
  }
}
```

Omit the file or the coupling key to inherit the KB default. An unreadable file, invalid JSON or a malformed selected binding stops resolution. `entryPoint` names an installed skill or adapter in the enabled harness.

Provider selection, named YAML maps and prompt adapters are planned in [#800](https://github.com/foomakers/pair/issues/800), [#811](https://github.com/foomakers/pair/issues/811) and [#812](https://github.com/foomakers/pair/issues/812). The examples explain the design. Use the existing review skill for the current built-in behavior.

1. Find the slot in the [capability inventory](#capability-slot-inventory) and check what its contract requires.
2. Install or enable the skill in the chosen harness. Record its qualified entry point when it comes from a plugin. A provider map references the installed entry point.
3. Select a named provider map in the workflow. Project adoption takes precedence over a shipped file of the same name. Resolve each slot using the [provider contract's binding order](#provider-contract).
4. Preview the resolved map and effective binding sources before running. The review records the chosen entry point and the source of the binding beside the verdict.
5. For a skill with a different interface, put versioned request and result prompts beside the provider definition and reference the required mapping on that slot. The request prompt maps the allowed slot input to the installed skill. The result prompt normalizes the response. The process validates scope and required outputs, and the run evidence identifies the applied prompt revisions.

The map below selects an installed adapter for coupling and inherits other slot bindings. The prompt fields illustrate the shape planned for the binding.

```yaml
name: specialists
bindings:
  review.assess-coupling:
    entryPoint: local-coupling-adapter
    requestPrompt: prompts/coupling-request.md
    resultPrompt: prompts/coupling-result.md
```

An explicit malformed binding, unresolved entry point or incompatible contract stops before invocation. A missing or invalid required output stops the process at that slot. See [#801](https://github.com/foomakers/pair/issues/801) for compatibility and failure cases. The [#802 pilot](https://github.com/foomakers/pair/issues/802) exercises a pinned external coupling skill and the built-in on the same diff. [ADR-042](https://github.com/foomakers/pair/blob/main/.pair/adoption/tech/adr/adr-042-capability-provider-contracts.md) defines the terms and process ownership.

### Review coupling walkthrough

Review supplies the PR diff and asks for a diff-scoped assessment in [Step 2.6](../../.claude/skills/pair-process-review/SKILL.md#step-26-architecture-coupling-assessment). The example PR adds a copy of Checkout's internal discount rules to Billing. The services have separate teams and release schedules. Checkout is a volatile core subdomain. Use this same PR and head for both bindings.

**Slot declaration**

```yaml
slot: review.assess-coupling
defaultEntryPoint: pair-capability-assess-coupling
contractVersion: 1
inputs:
  scope: literal diff
  diff: current PR diff and access to both ends of touched integrations
outputs:
  verdict: one line with balance severity and reason
  findings: collapsed details with evidence for all three dimensions
failure: stop
onAbsent: render Architecture (Coupling) as not assessed and continue
```

The verdict uses `balanced`, `tolerable`, `significant` or `critical`. The findings block can be empty of findings for a balanced result. Each finding cites the touched relationship and its integration strength, socio-technical distance and volatility. Both bindings are output-only in diff scope. [Built-in composition interface](../../.claude/skills/pair-capability-assess-coupling/SKILL.md#composition-interface)

**Current default and planned project selection**

Review currently invokes the built-in with `$scope: diff` and the current PR diff. The YAML below illustrates a partial named provider map that binds `review.assess-coupling` to an installed adapter. Omitted slots keep their project per-slot override when present and use the shipped default otherwise. [Provider selection rollout #800](https://github.com/foomakers/pair/issues/800)

```yaml
name: specialists
bindings:
  review.assess-coupling:
    entryPoint: local-coupling-adapter
```

The adapter declares the same contract at its entry point.

```yaml
entryPoint: local-coupling-adapter
slot: review.assess-coupling
contractVersions: [1]
inputs:
  scope: literal diff
  diff: current PR diff and access to both ends of touched integrations
outputs:
  verdict: one line with balance severity and reason
  findings: collapsed details with evidence for all three dimensions
failure: stop
```

The adapter passes the supplied diff as its installed analyzer's change set, restricts analysis to touched integrations and makes the evidence at both ends available. It maps the analyzer's highest severity and reason to `verdict` and renders its assessed relationships as the `findings` details block. It checks the severity and the three dimensions against the slot's output requirements and surfaces analyzer errors as failures. In this example, the built-in and the planned adapter binding produce the same two outputs.

**Architecture (Coupling)**

Critical — Billing now duplicates Checkout's volatile discount rule across teams and services.

<details>
<summary>1 coupling finding</summary>

- Critical · Billing ↔ Checkout · Strength: functional (duplicated rule) · Distance: high (teams and services) · Volatility: high (core discount policy). Reduce strength by using a published pricing contract. Verify that Checkout alone implements the discount rule.

</details>

[Step 5.1](../../.claude/skills/pair-process-review/SKILL.md#step-51-compile-review-report) embeds the verdict and details in the review body. If the review-time matrix is active, review raises Coupling balance to red for this unbalanced, volatile relationship and raises the overall tier if necessary. A lower result leaves the matrix floor in place. Review updates the PR description and reprojects the risk tag where configured. Review applies the gates and decides the merge recommendation in [Step 5.2](../../.claude/skills/pair-process-review/SKILL.md#step-52-make-review-decision). The assessment supplies evidence under the output-only rule.

| Case | Contract outcome |
| --- | --- |
| Selected map binds only `review.assess-security`, with a project per-slot override for coupling | With no invocation override for coupling, review uses the project per-slot provider for `review.assess-coupling`. |
| Shipped default wins, built-in absent | Step 2.6 renders **Architecture (Coupling) — not assessed** and continues to Step 2.7. |
| Installed `local-coupling-adapter` declares only `contractVersions: [2]` | Identity matches but version 1 is unsupported. Reject before invocation. Install or adapt a version-1 provider, or clear the overrides for this slot to use the shipped default. |
| Explicit adapter is missing | Reject the selection before invocation. Install the named adapter or correct the selection. |
| Provider fails or reports only a verdict with no findings output | Stop at the slot and report the failure or missing field. Repair the provider or adapter and rerun against the same PR head. |

### Capability slot inventory

A slot identifies a capability call by its owning process and purpose. The tables record the built-in provider and the caller's current behavior. **Required when installed** means the caller normally invokes the provider and has an explicit absence branch. **Required** reflects the caller's composition contract. The absence column records the actual fallback, including cases where a required call can be completed manually. Repeated calls to one slot share a row when they serve the same purpose.

#### Bootstrap

| Slot | Call site and condition | Built-in provider | Use | If absent | Consumer |
| --- | --- | --- | --- | --- | --- |
| `bootstrap.record-decision` | [1.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-12-categorize-project), [2.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional), [2.3](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-23-gather-information-per-section), [3.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-32-quality-gate-setup) · confirmed categorization, adopted technical choices, assessment proposals and gate decisions | `record-decision` | Required | Warn and record the decisions and adoption manually | Adoption files and ADR/ADL records used by standards and finalization |
| `bootstrap.assess-architecture` | [2.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional) · architecture unresolved | `assess-architecture` | Optional | Guided manual assessment or quick defaults | Architecture proposal for decision recording, stack and infrastructure |
| `bootstrap.assess-stack` | [2.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional) · stack unresolved | `assess-stack` | Optional | Guided manual assessment or quick defaults | Core stack proposal for decision recording, testing and AI assessment |
| `bootstrap.assess-testing` | [2.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional) · testing strategy unresolved | `assess-testing` | Optional | Guided manual assessment or quick defaults | Testing section of the stack proposal for decision recording |
| `bootstrap.assess-ai` | [2.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional) · AI tooling unresolved | `assess-ai` | Optional | Guided manual assessment or quick defaults | AI section of the stack proposal for decision recording |
| `bootstrap.assess-infrastructure` | [2.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional) · infrastructure unresolved | `assess-infrastructure` | Optional | Guided manual assessment or quick defaults | Infrastructure proposal for decision recording and observability |
| `bootstrap.assess-observability` | [2.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional) · observability unresolved | `assess-observability` | Optional | Guided manual assessment or quick defaults | Observability section of the infrastructure proposal for decision recording |
| `bootstrap.assess-methodology` | [2.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional) · methodology unresolved | `assess-methodology` | Optional | Guided manual assessment or quick defaults | Methodology section of way of working for decision recording |
| `bootstrap.assess-pm` | [2.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional) · PM choice unresolved | `assess-pm` | Optional | Guided manual assessment or quick defaults | PM proposal for setup via delegated `setup-pm` or recording via `record-decision` |
| `bootstrap.map-subdomains` | [3.5.1](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-351-subdomain-placement) · catalog unpopulated, scope `all` | `map-subdomains` | Optional | Note skip and proceed to context mapping | Subdomain catalog for context mapping and final summary |
| `bootstrap.map-contexts` | [3.5.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-352-bounded-context-placement) · catalog unpopulated, scope `all` after technical adoption | `map-contexts` | Optional | Note skip and proceed to classification setup | Context catalog and map for final summary and technical adoption |
| `bootstrap.setup-pm` | [4.2](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-42-pm-tool-configuration) · PM tool unconfigured | `setup-pm` | Required | Warn and skip PM configuration | PM adoption and final summary |
| `bootstrap.setup-harness` | [4.2b](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-42b-agent-harness-configuration-optional) · offered in guided mode and accepted | `setup-harness` | Optional | Warn and keep the current harness | Harness setup result in final summary |

Partial assessment installs run the available providers and warn for each skipped one. The manual path still needs a decision when the cascade supplies no safe default. [Assessment orchestration](../../.claude/skills/pair-process-bootstrap/SKILL.md#step-22-assessment-phase-optional)

#### Brainstorm

| Slot | Call site and condition | Built-in provider | Use | If absent | Consumer |
| --- | --- | --- | --- | --- | --- |
| `brainstorm.grill` | [Phase 1](../../.claude/skills/pair-process-brainstorm/SKILL.md#phase-1-interview--raw-requirements-blob) · interview with resolved theme and context | `grill` | Required when installed | Warn and run the interview inline | Requirements blob for placement, then tree triage |
| `brainstorm.map-subdomains` | [Phase 2](../../.claude/skills/pair-process-brainstorm/SKILL.md#phase-2-domain-integration) · broad/functional; also broad/technical alongside context mapping | `map-subdomains` | Optional | Warn and skip domain placement | Subdomain placement for triage and epic writer's scoped map reuse |
| `brainstorm.map-contexts` | [Phase 2](../../.claude/skills/pair-process-brainstorm/SKILL.md#phase-2-domain-integration) · all punctual discoveries (functional or technical), including story roots, untyped roots and free themes. Broad technical discoveries call it after subdomain mapping. [Orientation matrix](https://github.com/foomakers/pair/blob/main/packages/knowledge-hub/dataset/.skills/process/brainstorm/parametrization.md#orientation-matrix) | `map-contexts` | Optional | Warn and skip context mapping | Context placement and relationship verdict for triage |
| `brainstorm.record-decision` | [Phase 2](../../.claude/skills/pair-process-brainstorm/SKILL.md#phase-2-domain-integration) · developer approves a domain rule change requiring a DDR | `record-decision` | Optional | Warn and record the conflict in the tree rationale | DDR and rationale for the draft tree |

#### Planning

| Slot | Call site and condition | Built-in provider | Use | If absent | Consumer |
| --- | --- | --- | --- | --- | --- |
| `plan-initiatives.write-issue` | [4](../../.claude/skills/pair-process-plan-initiatives/SKILL.md#step-4-initiative-creation) · approved initiatives | `write-issue` | Required | Present initiative documents for manual filing | Initiative IDs for dependency mapping and roadmap |
| `plan-epics.map-subdomains` | [3.5](../../.claude/skills/pair-process-plan-epics/SKILL.md#step-35-domain-mapping-scoped) · approved breakdown with capability areas still to place | `map-subdomains` | Optional | Note skip and proceed to issue writes | Scoped domain placement for epic planning |
| `plan-epics.write-issue` | [4](../../.claude/skills/pair-process-plan-epics/SKILL.md#step-4-epic-creation) · confirmed create/update proposals | `write-issue` | Required | Present epic documents for manual filing | Epic IDs and initiative links for completion |
| `plan-stories.write-issue` | [4](../../.claude/skills/pair-process-plan-stories/SKILL.md#step-4-story-definition--invest-validation) · confirmed create/update proposals after INVEST | `write-issue` | Required | Present story documents for manual filing | Draft story IDs and epic links for coverage validation |
| `plan-tasks.map-contexts` | [2.5](../../.claude/skills/pair-process-plan-tasks/SKILL.md#step-25-context-mapping-scoped) · story-touched contexts and services | `map-contexts` | Optional | Note skip and continue task breakdown | Context map for task identification |
| `plan-tasks.write-issue` | [6](../../.claude/skills/pair-process-plan-tasks/SKILL.md#step-6-pm-tool-update), [7](../../.claude/skills/pair-process-plan-tasks/SKILL.md#step-7-already-complete-update-optional-path) · new breakdown or approved inline task update | `write-issue` | Required | Present the assembled body for manual update | Story task checklist, dependencies and AC coverage for implementation |

#### Refine story

| Slot | Call site and condition | Built-in provider | Use | If absent | Consumer |
| --- | --- | --- | --- | --- | --- |
| `refine-story.grill` | [Phase 0](../../.claude/skills/pair-process-refine-story/SKILL.md#phase-0-shared-understanding-sync-grill--blocking) · alignment required and autonomous prepare exception inactive | `grill` | Required when installed | Warn and use the explicit approvals in Steps 2–4 | Confirmed alignment synthesis for refined story sections |
| `refine-story.map-subdomains` | [2](../../.claude/skills/pair-process-refine-story/SKILL.md#step-2-requirements-analysis) · story capability area | `map-subdomains` | Optional | Warn and skip domain placement | Functional analysis and classification's Business impact dimension |
| `refine-story.map-contexts` | [3](../../.claude/skills/pair-process-refine-story/SKILL.md#step-3-technical-analysis) · story-touched contexts or services | `map-contexts` | Optional | Warn and skip context mapping, coupling reads “not assessed” | Technical analysis and classification's Coupling balance dimension |
| `refine-story.classify` | [3b](../../.claude/skills/pair-process-refine-story/SKILL.md#step-3b-classification-shift-left-matrix) · classification enabled, context `refinement` | `classify` | Optional | Warn, leave matrix empty and continue to sprint readiness | Story Classification and the refinement tier used by review |
| `refine-story.write-issue` | [5](../../.claude/skills/pair-process-refine-story/SKILL.md#step-5-documentation-and-pm-tool-update), [6](../../.claude/skills/pair-process-refine-story/SKILL.md#step-6-already-ready-update-optional-path) · new refinement or approved already-Ready update | `write-issue` | Required | Present refined content for manual update | Story body and conditional Ready transition for task planning |

#### Implement

| Slot | Call site and condition | Built-in provider | Use | If absent | Consumer |
| --- | --- | --- | --- | --- | --- |
| `implement.checkpoint` | [0.0](../../.claude/skills/pair-process-implement/SKILL.md#step-00-resume-probe-checkpoint--never-skip), [2.3](../../.claude/skills/pair-process-implement/SKILL.md#step-23-execute-implementation), [2.8](../../.claude/skills/pair-process-implement/SKILL.md#step-28-task-completion), [3.2](../../.claude/skills/pair-process-implement/SKILL.md#step-32-write-the-checkpoint-handoff-artifact) · resume, TDD phase boundary, task close and PR handoff | `checkpoint` | Required | Git/PM resume and inline publish handoff. TDD phase changes require verified handoff evidence | Next task or TDD worker and the publisher |
| `implement.assess-stack` | [2.4](../../.claude/skills/pair-process-implement/SKILL.md#step-24-check-for-new-dependencies), [2.6](../../.claude/skills/pair-process-implement/SKILL.md#step-26-verify-adoption-compliance) · new dependency or stack non-conformity | `assess-stack` | Optional | Warn and ask for manual verification | Dependency decision and adoption compliance |
| `implement.record-decision` | [2.5](../../.claude/skills/pair-process-implement/SKILL.md#step-25-check-for-decisions), [2.6](../../.claude/skills/pair-process-implement/SKILL.md#step-26-verify-adoption-compliance) · new decision or unresolved architectural gap | `record-decision` | Required | No automatic record. Required adoption evidence must be supplied before verification passes | ADR/ADL and compliance evidence |
| `implement.verify-adoption` | [2.6](../../.claude/skills/pair-process-implement/SKILL.md#step-26-verify-adoption-compliance) · before task completion | `verify-adoption` | Optional | Warn, request manual verification and continue | Non-conformities for resolution before commit |
| `implement.verify-quality` | [2.7](../../.claude/skills/pair-process-implement/SKILL.md#step-27-verify-quality) · task gate unless delegated to caller | `verify-quality` | Required | Unspecified for provider absence. Missing gate command falls back to individual checks | Task completion gated on scoped results |
| `implement.tick-task` | [2.8](../../.claude/skills/pair-process-implement/SKILL.md#step-28-task-completion), [3.1](../../.claude/skills/pair-process-implement/SKILL.md#step-31-final-commit-if-commit-per-story) · completed task, including interrupted story-commit catch-up | `write-issue` | Optional | Warn or queue tick failure and continue | Story checkbox and progress batch |
| `implement.comment-progress` | [3.1b](../../.claude/skills/pair-process-implement/SKILL.md#step-31b-flush-the-task-progress-comment) · nonempty unflushed progress batch, including halt | `write-issue` | Optional | Report outcomes in process output and continue | Story progress comment or local report |
| `implement.publish-pr` | [3.3](../../.claude/skills/pair-process-implement/SKILL.md#step-33-publish-the-pr-via-a-handoff-only-subagent) · closing handoff or retry | `publish-pr` | Required | Halt before publication | Verified PR and head for review or the workflow host |

#### Review

| Slot | Call site and condition | Built-in provider | Use | If absent | Consumer |
| --- | --- | --- | --- | --- | --- |
| `review.classify` | [1.5](../../.claude/skills/pair-process-review/SKILL.md#step-15-classification-risk-matrix-from-the-diff) · classification enabled and current head unclassified, context `review` | `classify` | Required when installed | Warn and continue without a review-time matrix | PR description, projected tags where configured, tier-aware checks and review verdict |
| `review.verify-quality` | [2.1](../../.claude/skills/pair-process-review/SKILL.md#step-21-quality-gates) · current head without cached passing checks | `verify-quality` | Required | Unspecified. Review needs authoritative gate results for approval | Gate evidence for the verdict cap and PR-state synthesis |
| `review.record-decision` | [2.3](../../.claude/skills/pair-process-review/SKILL.md#step-23-architecture--adr-compliance), [3.2](../../.claude/skills/pair-process-review/SKILL.md#step-32-run-adoption-check) · missing ADR or approved stack proposal | `record-decision` | Required | No automatic record. Missing ADR still halts review until recorded | ADR or adoption entry for compliance and verdict |
| `review.assess-security` | [2.4](../../.claude/skills/pair-process-review/SKILL.md#step-24-security-assessment) · current diff, mode `review` | `assess-security` | Required when installed | Keep the five sections as “not assessed” and manually read the diff | Security sections, raise-only Security relevance and review decision |
| `review.assess-cost` | [2.5](../../.claude/skills/pair-process-review/SKILL.md#step-25-cost-assessment) · current diff | `assess-cost` | Required when installed | Keep Cost as “not assessed” | Cost section and human sign-off requirement for red cost |
| `review.assess-coupling` | [2.6](../../.claude/skills/pair-process-review/SKILL.md#step-26-architecture-coupling-assessment) · current diff, scope `diff` | `assess-coupling` | Required when installed | Keep Architecture (Coupling) as “not assessed” and continue to Step 2.7 | Review body and raise-only Coupling balance when classification is enabled |
| `review.verify-adoption` | [3.2](../../.claude/skills/pair-process-review/SKILL.md#step-32-run-adoption-check) · adoption levels 1 or 2 | `verify-adoption` | Optional | Inline dependency scan at level 3, or report manual compliance at level 4 | Adoption findings for the review report and decision |
| `review.assess-stack` | [3.2](../../.claude/skills/pair-process-review/SKILL.md#step-32-run-adoption-check) · unlisted dependencies at adoption levels 1 or 3 | `assess-stack` | Optional | Flag unlisted dependencies for manual resolution where checked. With both providers absent, level 4 skips automated compliance | Stack proposal for approval and recording, or a review finding |
| `review.verify-done` | [4.1](../../.claude/skills/pair-process-review/SKILL.md#step-41-definition-of-done) · uncached DoD for the current commit | `verify-done` | Required | Unspecified | DoD failures and missing-ADR halts for review |
| `review.analyze-debt` | [4.2](../../.claude/skills/pair-process-review/SKILL.md#step-42-tech-debt-assessment) · uncached debt report | `analyze-debt` | Required when installed | Skip and note in report | Tech Debt section and severity-based findings |
| `review.execute-manual-tests` | [Phase 6](../../.claude/skills/pair-process-review/SKILL.md#phase-6-merge--close-approved-only-optional) · after a standalone merge if a suite exists, priority `P0` | `execute-manual-tests` | Optional | Log skip and complete merge flow | Post-merge validation report |

[Fix](../../.claude/skills/pair-process-fix/SKILL.md#algorithm) and [specify PRD](../../.claude/skills/pair-process-specify-prd/SKILL.md#phase-0-detect-existing-prd-idempotency-gate) have no direct capability calls. Fix applies the supplied findings scope and gate list. Specify PRD owns its interview, drafting and acceptance flow.

#### Process ownership

- The process supplies each call's scope and orders calls around prerequisites and outputs. Bootstrap alone uses `all` for domain mapping. Brainstorm and planning scope placement to their approved discovery or breakdown. Refinement scopes placement to the story, and review scopes assessments to the PR diff. Without domain catalogs, the mapping capabilities can use system areas.
- Bootstrap owns its required PRD and adoption decisions, gate configuration and final consistency check. Planning owns candidate selection, approval, validation and completion. Brainstorm owns its three-phase order and triage, and chooses the process writer (`plan-epics` or `plan-stories`) for the resolved parent.
- Refinement controls alignment, approvals and Ready. The shared quality model defines classification criteria. Refinement commissions the initial matrix. Review applies the refinement floor and reconciles assessment signals raise-only.
- Implementation owns task order, test evidence, commit policy and the choice to enter publication. Publication remains gated by the publisher. Review owns gate authority, its verdict and merge recommendation. Humans or explicitly adopted workflow steps supply approvals and merge authority.

## Authoring Standard

Every skill is held to an effectiveness standard, not just structural conformance. The goal is repeatable execution — the executor follows the same steps each time, whatever the run produces. Nine principles, each with its check (full standard, with illustrative examples, and review checklist: website contributing guide "Writing Skills"; recorded as ADR-010):

1. **Description = trigger** — the description names the skill's purpose and enumerates its distinct trigger branches; two clauses covering the same branch in different words still collapse into one branch, so merge them; mostly-composed capabilities carry a lean reach clause (e.g. "Composed by `/pair-process-refine-story`; invoke directly when …") instead of a trigger list; algorithm detail stays in the body. *Check: every clause maps to a distinct branch; nothing that only matters after loading.*
2. **Information hierarchy** — steps first, in-file reference second, branch-specific reference pushed to a sibling file pulled in through a context pointer (its phrasing, not its target, is what makes it fire reliably); keep inline what every run passes through, move out what only a subset of runs reach. *Check: "does every run need this before acting?" decides the rung.*
3. **Completion criteria** — every Verify beat leaves no room for a judgment call (from observable state alone, the step either happened or it didn't) and is exhaustive where thoroughness matters; a criterion loose enough to pass by default invites premature completion. *Check: two executors couldn't disagree on whether it's satisfied.*
4. **Pruning** — one home per meaning (shared conventions live once; skills keep deltas); every line passes a relevance test; every sentence passes a no-op check (strip it out — would the model act differently without it? cut failing sentences outright); prune on every edit before sediment settles. *Check: the meaning you're adding doesn't already live elsewhere.*
5. **Leading words** — compact pretrained concepts repeated as tokens (*idempotent*, *scope*, *gate*, *halt*) anchor behavior in the body and invocation in the description at minimal token cost. *Check: prose restating one idea across sentences collapses into one strong word.*
6. **Positive phrasing** — state what the executor should do; spelling out the banned behavior instead just pulls it into view. A prohibition belongs only where no positive phrasing closes the same gap, and even then the positive instruction sits right beside it. *Check: rewrite each "never" as a positive instruction; keep the negation only where that rewrite fails, with the positive alternative stated next to it.*
7. **Co-location** — a concept's definition, its rules, and its exceptions grouped under the one heading that governs the step, not scattered wherever they were written. *Check: no load-bearing rule stranded in a distant Notes section.*
8. **Constraints** — the spec caps `name` at 64 and `description` at 1024 characters separately; Pair adopts a stricter combined ≤1024 bound for both together. Dataset skills carry only agentskills.io-spec top-level frontmatter (`name` + `description` required; optional `license`, `compatibility`, `metadata`, `allowed-tools`) plus `version`/`author` as a tolerated Pair extension at top level (the spec only shows those under `metadata:`) for provenance tracking — no assistant-specific fields. Dataset and installed mirror change in the same commit. *Check: char count against the combined bound, frontmatter field diff against spec + tolerated extension, commit touches both copies.*
9. **Evaluation** — should-trigger / should-not-trigger prompt sets per skill family, run in fresh sessions; description rewrites record before/after results, and a regression reverts the rewrite. *Check: evidence recorded per rewritten description.*

## Callers Matrix (Scoped Capabilities)

See the [capability slot inventory](#capability-slot-inventory) for the call sites, scope and consumers of domain mapping and classification.

## Migration Notes

**map-subdomains, map-contexts: process → capability (D24, #246)**

- Old path: `.skills/process/map-subdomains/`, `.skills/process/map-contexts/` — new path: `.skills/capability/map-subdomains/`, `.skills/capability/map-contexts/`.
- Installed command names change accordingly: `/pair-process-map-subdomains` → `/pair-capability-map-subdomains`; `/pair-process-map-contexts` → `/pair-capability-map-contexts`. Unprefixed dataset command names (`map-subdomains`, `map-contexts`) are unchanged.
- Invocation contract changed: `$scope` is now **required** and means "items/areas the caller touched" (not `all`/`single`). Full-catalog `$scope: all` is now bootstrap-only.
- New behavior: graceful "system areas" fallback when no DDD artifacts exist; `Volatility` field on subdomains; per-relationship strength/distance/volatility assessment with an approval gate on unbalanced+volatile relationships (see `subdomain-template.md`, `bounded-context-template.md`).
- No standalone process step or how-to remains for domain mapping — how-to guides 04 (define-subdomains) and 05 (define-bounded-contexts) were removed; each caller's own how-to (02, 03, 06, 08, 09) now references the capability inline at the point it's invoked, scoped per the [Callers Matrix](#callers-matrix-scoped-capabilities) above. The capability's own `SKILL.md` ([map-subdomains](../../.claude/skills/pair-capability-map-subdomains/SKILL.md), [map-contexts](../../.claude/skills/pair-capability-map-contexts/SKILL.md)) is the canonical reference for its algorithm, fallback behavior, and templates.

**assess-debt, assess-code-quality: assess → analyze (skill naming taxonomy, #313/T8)**

- Rationale: `assess-*` conflated two operations. The corpus now uses three distinct verbs — **`verify-*`** (conformance pass/fail), **`assess-*`** (evaluate options + PROPOSE an adoption choice — the 8 decision skills), **`analyze-*`** (analyze + REPORT only, never blocks, proposes no adoption decision). The two report skills were misfiled under `assess-*` and are renamed to the `analyze-*` verb. Recorded as ADL `2026-07-13-skill-naming-verb-taxonomy.md` in the project decision log.
- Old path: `.skills/capability/assess-debt/`, `.skills/capability/assess-code-quality/` — new path: `.skills/capability/analyze-debt/`, `.skills/capability/analyze-code-quality/`.
- Installed command names change accordingly: `/pair-capability-assess-debt` → `/pair-capability-analyze-debt`; `/pair-capability-assess-code-quality` → `/pair-capability-analyze-code-quality`. Unprefixed dataset command names change too: `assess-debt` → `analyze-debt`, `assess-code-quality` → `analyze-code-quality`.
- No behavior change: both remain output-only report producers (per ADR-009); only the verb/name changed. Skill count stays 35.

## How Skills Relate to How-To Guides

- **How-to guides** = workflow orchestrators (the "what" and "when")
- **Skills** = operational detail (the "how")
- No duplication: skills contain the algorithm, how-to guides describe the workflow context

When skills are installed, invoke them directly. When not installed, follow the how-to guide manually.

## Adoption Files

Skills read from and write to adoption files in `.pair/adoption/`:

| Area | Adoption File | Skills That Read | Skills That Write |
|------|--------------|------------------|-------------------|
| Tech stack | `tech/tech-stack.md` | `/pair-capability-verify-adoption`, `/pair-process-review` | `/pair-capability-assess-stack`, `/pair-process-bootstrap` |
| Architecture | `tech/architecture.md` | `/pair-capability-verify-adoption`, `/pair-process-review` | `/pair-capability-assess-architecture` |
| Way of working | `tech/way-of-working.md` | `/pair-process-implement`, `/pair-process-review`, `/pair-capability-estimate` | `/pair-capability-assess-methodology`, `/pair-capability-setup-pm` |
| Decisions (ADR) | `tech/adr/*.md` | `/pair-capability-verify-adoption`, `/pair-process-review`, `/pair-process-plan-stories`, `/pair-process-refine-story`, `/pair-process-brainstorm` (adoption-informed generation) | `/pair-capability-record-decision` |
| Decisions (ADL) | `decision-log/*.md` | `/pair-capability-verify-adoption`, `/pair-process-plan-stories`, `/pair-process-refine-story`, `/pair-process-brainstorm` (adoption-informed generation) | `/pair-capability-record-decision` |
| Domain (context map / subdomain contexts) | `product/context-map.md`, `product/subdomain/*.context.md` | `/pair-process-brainstorm`, `/pair-process-refine-story`, `/pair-process-plan-initiatives`, `/pair-process-plan-epics`, `/pair-process-plan-stories`, `/pair-process-plan-tasks` | `/pair-capability-record-decision` (decision-backed sections), `/pair-process-brainstorm`, `/pair-process-refine-story` (inline glossary/entity/rule maintenance) |
| Package-local adoption (opt-in override) | central router `## Package-Local Adoption` + `<pkg>/.pair/<area>.md` | `/pair-process-review`, `/assess-*` (diff-scoped), `/pair-process-refine-story` (story-scoped) — see [scoped context resolution](guidelines/technical-standards/ai-development/skill-conventions/scoped-context-resolution.md) and [package-local adoption](guidelines/technical-standards/ai-development/skill-conventions/package-local-adoption.md) | none — skills only PROPOSE activation; a human approves |
| Classification delta | `tech/risk-matrix.md` | `/pair-capability-classify`, `/pair-process-review` | `/pair-capability-classify` (`## Tag Projection`), `/pair-process-bootstrap` (`## Criticality Table`, `## Overrides`, for the families Phase 3.6 asks about — the dimension-resolution family `business-impact.trivial-diff` is hand-authored, quality model §6) — **section ownership is the invariant**: writers of this file share it section by section, never whole-file |

## Navigation

- **Start here**: Run `/pair-next` to determine what to do — or `/pair-next --mode analysis|implementation|review` to run a whole phase
- **Process flow**: (`/pair-process-brainstorm` — optional discovery) → `/pair-process-specify-prd` → `/pair-process-bootstrap` → `/pair-process-plan-initiatives` → ... → `/pair-process-implement` → `/pair-process-review`
- **Independent capability**: Any capability skill can be invoked directly (e.g., `/pair-capability-estimate`, `/pair-capability-analyze-debt`)
