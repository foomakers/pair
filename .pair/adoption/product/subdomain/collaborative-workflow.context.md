# Collaborative Workflow — Context

> Co-located sibling of `subdomain/collaborative-workflow.md`. Created lazily when this subdomain's inline context in `context-map.md` outgrew the shared file — the maintaining session proposed the split, the human approved. Maintained inline per the [Context Map Maintenance](../../../knowledge/guidelines/architecture/design-patterns/context-map-maintenance.md) guideline.

Collaborative Workflow is Pair's Core subdomain — coordinating developers and AI across every phase of product development. Its ubiquitous language is both the **collaboration domain** (epics, stories, decisions) and the **way-of-working mechanics** that implement it (states, phases, checkpoints). Pointers cite the deciding artifact: decision codes `D*` and gaps `G*` live in the requirements-triage / gap-analysis working docs; adopted ADRs, decision-log entries, and guidelines are linked; issues use `#<n>` (epic [#202](https://github.com/foomakers/pair/issues/202)).

## Glossary

Ubiquitous language scoped to this subdomain.

| Term | Definition |
| --- | --- |
| Epic | A major area of functionality; the top of the work-item hierarchy Pair helps break down. |
| User Story | A vertical slice of user value under an epic, carrying its own acceptance criteria. |
| Task | An implementation unit under a story — the granularity a coding session executes. |
| Phase | A stage of the development lifecycle Pair guides, from requirements definition to delivery. |
| Decision validation | Real-time confirmation of an AI-proposed choice against the project's/team's choices *before* acting — the mechanism that mitigates misalignment. |
| Project type | The project category (pet / startup-scaleup / enterprise) that selects a tailored workflow and guideline set. |
| Macrostato (Macrostate) | A canonical Pair workflow state in the fixed model `Draft → Ready → In Progress → Review → Done`. Skills reason only over macrostates, never over raw board labels. Ref: [ADR canonical-states](../../tech/adr/adr-011-canonical-states-state-mapping.md), D3. |
| State mapping (n-m) | The adoption delta (`way-of-working.md`) mapping many board states to one macrostato; omitted mapping ⇒ canonical names. Ref: [canonical-states guideline](../../../knowledge/guidelines/collaboration/project-management-tool/canonical-states.md), D21. |
| DoR (Definition of Ready) | Criteria a story must meet to enter development; the primary signal is the mapped `Ready` macrostato, with DoR-on-body as fallback. Ref: [#241](https://github.com/foomakers/pair/issues/241), D4. |
| DoD (Definition of Done) | Criteria for a story to be Done: AC satisfied, PR approved for its risk tier, CI green, no critical bugs. Ref: [#241](https://github.com/foomakers/pair/issues/241), G1. |
| Context Map | The dispatcher + index + core domain-model artifact (`adoption/product/context-map.md`): shared glossary, entities and rules, with lazy per-subdomain `<slug>.context.md` files; maintained inline by brainstorm/refine. Ref: [context-map-maintenance](../../../knowledge/guidelines/architecture/design-patterns/context-map-maintenance.md). |
| Risk Tier | The chromatic merge-gating level (`risk:green\|yellow\|red`) projected from the classification matrix; the highest assessed dimension wins, and a review can raise it, never lower. Ref: [risk-matrix.md](../../tech/risk-matrix.md). |
| Risk Matrix | The per-dimension classification (criticality, change/diff risk, business impact, security, coupling) built by `/pair-capability-classify`; this project's delta over KB defaults lives in `tech/risk-matrix.md`. |
| DDR (Domain Decision Record) | The third decision type: a domain decision recorded only when hard to reverse, surprising and a real trade-off; the context map holds the current state, the DDR the why. |
| Working area | `.pair/working/` — operational, task-scoped artifacts (checkpoints, reports, PR analyses). Excluded from every registry, so install/update never write or delete it. |
| Discovery level | Whether a brainstorm explores **broad** (a feature/initiative spanning several capabilities) or **punctual** (a single story) scope; deduced from the `$root` issue type, or asked as the first interview question. Ref: [#230](https://github.com/foomakers/pair/issues/230), Q7. |
| Discovery orientation | Whether a brainstorm reads a scope as **functional** (business capability) or **technical** (contexts/integrations); deduced from the `$root` issue's tags (`tech`/`tech-debt`/`infra` ⇒ technical), which win over the type-derived default. Ref: [#230](https://github.com/foomakers/pair/issues/230), R3.2. |
| Raw requirements blob | The unstructured output of a brainstorm's interview phase — findings per sub-question, open items, flagged assumptions — carried into the domain phase; never written to the PM tool as-is. Ref: [#230](https://github.com/foomakers/pair/issues/230), R3.7. |
| Candidate tree | The set of proposed vertical slices a discovery or decomposition pass produces, triaged EXTEND-vs-CREATE against the existing backlog *before* any write. Ref: [to-issues triage](../../../knowledge/guidelines/technical-standards/ai-development/skill-conventions/to-issues-triage.md), [#230](https://github.com/foomakers/pair/issues/230), R3.1. |
| Engine | An agent process `pair run` can drive — today `pi`, `opencode` or `claude -p`. Distinct from a **harness** (an environment configured to execute pair's process, #450) and from a **model provider**: one harness may be driven as an engine, and the same engine may run several providers. Ref: [agent-harness framework](../../../knowledge/guidelines/technical-standards/ai-development/agent-harness/README.md), [#451](https://github.com/foomakers/pair/issues/451). |
| Engine resolution | Choosing the active engine by the precedence `--engine` > `pair.config.json` (`{"engine":{"id":…}}`) > schema default, and PRINTING the resolved command with the level that produced it before anything executes. A malformed declaration is an error, never a silent fall-back to the default. Ref: [#451](https://github.com/foomakers/pair/issues/451). |
| Workflow | Process steps composed by a logic the project can describe: a versioned YAML file of steps. The top layer of pair: knowledge base → adoption → capability → process → workflow. GitHub's is always written "GitHub Actions workflow" |
| Named capability provider | A versioned YAML map that workflows select by name. Each entry binds a capability slot to an installed skill or adapter. The slot owns its contract. Omitted entries inherit the shipped `default` map’s binding. [#811](https://github.com/foomakers/pair/issues/811) |
| Step | A named entry of a workflow. Keys: `kind`, `uses`, `with`, `context`, `interactive`, `prompt` ([#641](https://github.com/foomakers/pair/issues/641)) |
| Kind | The type of a step: the shipped list, whose names reuse the step catalogue ids plus `generic`, and the project kinds declared in `.pair/adoption/tech/kinds/<name>.yaml`. Each kind has a contract: what it receives, what it returns, its options, when it asks for a human. Its default implementation is the pair skill; `uses` replaces it with another skill or a workflow ([#641](https://github.com/foomakers/pair/issues/641)) |
| Gate step | A step that runs a deterministic script, no LLM, and returns pass or fail. |
| Approval step | A step that parks the run until a human answers. Escalation is an approval step, a step's `escalate` ([#728](https://github.com/foomakers/pair/issues/728)), or the **Supervisor** when the workflow declares one ([#641](https://github.com/foomakers/pair/issues/641), [DDR-001](../ddr/ddr-001-supervisor-term.md)) |
| Supervisor | An agent a workflow declares (`supervisor` key) as its first escalation level: the host wakes it on the declared triggers (or it watches the run), it may fix and instruct, and it talks only to the host over MCP; a human is reached through the host. Never approves, merges or skips a review, gate or approval ([#737](https://github.com/foomakers/pair/issues/737), [DDR-001](../ddr/ddr-001-supervisor-term.md)) |
| Process fault | A host-detected timeout, idle timeout, crash, missing final message or invalid agent result. A step that declares `retries` repeats the same launch up to that limit. Exhaustion yields `blocked` / `fault`, or `failed` / `invalid-result` for an invalid result. The host records each fault's diagnosis. [#704](https://github.com/foomakers/pair/issues/704) |
| Loop | A step that repeats its steps until the one named in `until` returns ok, at most `max` times ([#641](https://github.com/foomakers/pair/issues/641)) |
| Configuration | How a workflow runs: engine, model and effort per step, parallelism, telemetry. |
| Run | One execution of a workflow on one card, with its own directory: frozen workflow copy, state, per-step handoff, telemetry ([#641](https://github.com/foomakers/pair/issues/641)) |
| Host | What executes the steps a workflow declares ready: `pair run`, the in-session skill, or the Claude Workflow tool wrapper (`pair-workflow-run.js`, host `claude-workflow`). |
| Card | Any item on the board: initiative, epic or story. "Story" is used only for a story ([#641](https://github.com/foomakers/pair/issues/641)) |
| Telemetry | The measurement of a run (duration, tokens, outcomes per step), written beside the run state and never needed to run. Owned by this subdomain; off unless the configuration turns it on ([#641](https://github.com/foomakers/pair/issues/641)) |

## Entities

Domain entities and aggregates owned by this subdomain.

| Entity | Description |
| --- | --- |
| Collaboration artifact | An epic, story, or task and its refinement outputs — the shared work products Pair orchestrates collaboratively. Catalog data owner: collaboration artifacts. |
| Decision log | The record of workflow decisions and their outcomes over the project's life. Catalog data owner: decision logs. |
| Workflow state | The current macrostato of a work item; the value the state mapping resolves board labels to. Catalog data owner: workflow states. |
| Checkpoint / Handoff | Resumable progress state (story, branch, tasks done, decisions, remaining todos) written under `.pair/working/checkpoints/<story-id>.md`; the boundary primitive a zero-context session or subagent resumes from between refinement and implementation. Ref: `pair-capability-checkpoint`, D8, G5. |

## Rules and Invariants

Business rules scoped to this subdomain. Domain-wide rules stay in `context-map.md`'s Common Rules — not duplicated here.

- **Skills never read board state names directly** — they resolve every state through the state mapping to a macrostato. Violation: a skill hardcodes a board label and breaks on any project that renamed it. Ref: [ADR canonical-states](../../tech/adr/adr-011-canonical-states-state-mapping.md), D3.
- **The checkpoint is the boundary between refinement and implementation.** A fresh, zero-context session or subagent resumes from the checkpoint rather than re-deriving state. Violation: lost context and duplicated work across the handoff. Ref: D8.
- **Discovery never touches the PRD.** A brainstorm writes to the backlog (Draft items) and to domain context files only; a finding that changes product vision is surfaced as a `/pair-process-specify-prd` recommendation. Violation: product vision mutated by an exploratory session, outside the PRD's own review path. Ref: [#230](https://github.com/foomakers/pair/issues/230), R3.4.
- **Human decisions are explicit; the workflows pair ships keep a human on 🟡/🔴 and ship auto-merge off.** A human decision is an `approval` step written in the workflow file, and every workflow pair distributes holds one before `merge`. What runs a workflow enforces nothing of its own: it runs the steps the file declares, and `pair workflow validate` warns when a workflow merges with no approval before it. A project that removes or conditions the approval does it by an explicit, reviewable change to its own workflow file. Violation: a workflow shipped by pair merges unattended, or a declared approval step is skipped.
