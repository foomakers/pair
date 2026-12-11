# Decision: Agent Execution Layer (typed subagents + Workflow orchestrator)

## Date

2026-07-11 (amended 2026-07-18, 2026-08-13)

## Status

Active (amended 2026-08-13 — layer ships in the dataset, by [2026-08-13-the-agent-execution-layer-ships.md](2026-08-13-the-agent-execution-layer-ships.md))

## Category

Process / Tooling Decision

## Context

Executing Pair's backlog in parallel needs orchestration above the skills (implement → PR → independent review → fix, merge a human gate). Claude Code offers **typed subagents** (`.claude/agents/*.md`) and a **Workflow** DSL (`.claude/workflows/*.js`); other assistants (e.g. Codex) do not. Core framework or Claude-Code-specific add-on?

## Decision

**Introduce an optional agent execution layer, Claude-Code-specific and additive — NOT core.**

- **Roles** (`.claude/agents/`): `implementer` (implement + PR + fix; write-access; disciplined handoff via checkpoint; never merges) and `reviewer` (read-only; independent; **blind to the handoff** — reviews only story AC + PR diff + code; runs `/pair-process-review`).
- **Orchestrator** (`.claude/workflows/pair-implement-batch.js`): drives a mutex-safe batch of stories to PR-ready via the review↔fix loop; **never merges**.
- **Portability boundary:** the process *logic* stays in the **skills** (`SKILL.md`, portable cross-assistant, shipped in the dataset). Subagents + Workflow are an **execution layer** on top — not required; manual one-story-at-a-time use of the skills stays valid.
- **Distribution:** the layer (workflows AND the agent definitions they dispatch to) ships in the dataset and installs into every adopter's `.claude/workflows/` and `.claude/agents/`, unconditionally, no tool-gating (`pair install` writes both directories). Workflows spawn subagents by type, so shipping the workflow alone would leave unresolvable agent types. Record: [2026-08-13-the-agent-execution-layer-ships.md](2026-08-13-the-agent-execution-layer-ships.md).

Invariants baked into the layer:

- **Merge is always the human gate** — the orchestrator halts at PR-ready.
- **Review is independent and blind** — the handoff flows only in the authoring chain (implement → PR → fix), never into verification.
- **Isolation:** the authoring chain runs in a per-story worktree (`../pair-worktrees/<id>`); the reviewer inspects in a detached throwaway worktree — the main working tree is never mutated, so parallel batches don't collide.
- **All findings resolved:** the loop converges only when no *actionable* finding remains; by-design findings are marked `nonActionable` and surfaced to the human at the merge gate.
- **Escalation retry, not per-round check-in:** when a batch invocation escalates (round-cap reached, or `needsHumanDecision`) without a genuine design ambiguity or conflicting requirement, the operator re-invokes the same review↔fix cycle to convergence instead of asking permission for "another round". Pause only for a real ambiguity.
- **`nonActionable` still means fix it if it's fixable:** a finding marked `nonActionable`/by-design/out-of-scope is not an automatic pass — it means "don't force a fix that would be wrong for this specific reason" (e.g. creates a new inconsistency, contradicts an already-tracked deferred plan). A real, fixable finding, even outside the story's originally stated scope, is fixed in the same cycle, not deferred to an unscheduled follow-up. Only out-of-reasonable-size work (e.g. a repo-wide sweep) is deferred, after surfacing the scope call to the human.

## Alternatives Considered

- **Put orchestration inside a skill/subagent**: rejected — a subagent cannot spawn subagents, so multi-story orchestration must live in the Workflow script (its `agent()` calls are the spawns).
- **Make it core framework content**: rejected — subagents/Workflow are Claude-Code-specific; the portable core is the skills. This layer is additive.
- **Let the orchestrator merge autonomously**: rejected — merge stays a human gate.

## Consequences

- Folded into the framework via #255 (`pair-capability-publish-pr`), #256 (`pair-process-implement` composes checkpoint + publish-pr via subagent), #219 (supervisor loop; landed 2026-08-13, made the layer shipped).
- `.pair/working/` is git-ignored (checkpoints are task-scoped runtime state, D14 / working-artifacts-task-scoped).

## Adoption Impact

- `pair install` writes `.claude/workflows/` and `.claude/agents/` in downstream projects (distribution changed, design unchanged — hence amended, not superseded).
