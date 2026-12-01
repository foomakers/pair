# ADR-039: Parallel workflow steps with `needs`

## Status

Accepted

## Date

2026-12-01

## Context

Story #705 lets independent steps of one workflow run at once. Today a run is a linear sequence in file order, and ADR-031 defines `next` as returning one step. Two reviewers on one head, for example, must run one after the other.

## Options Considered

### Order every step explicitly

Each step would name its predecessor. Shipped workflows would change, and a typo in the chain would silently serialize the run.

### Dependency declaration with file order as the default

A step declares `needs: [<step>, ...]`. Without `needs`, the step waits for the previous step in file order, so every existing workflow runs as before. `needs: []` declares no dependency.

## Decision

Add an optional `needs` key to top-level executable steps, and to included steps through their caller.

- A step is ready when every step it needs has settled: `ok`, `skipped`, or `failed` with `on-failed: continue` (or an explicit `continue` escalation). `next` returns every ready step in file order, each written `running`. This revises ADR-031, where `next` returned one step.
- Callers pass the steps they have launched and not recorded (`inFlight`). A step in flight is not returned again. A step left `running` on disk with no process in flight launches again on resume.
- A step's input is the outputs of the steps it needs, transitively, merged in file order. Same-named arrays from two steps not ordered against each other are concatenated, each item's `id` prefixed by its step id. Ordered outputs override as before.
- The validator refuses `needs` naming an unknown or later step, `needs` inside a loop body, and two steps that can run at once where either writes the worktree (anything but `review` or `approval`, or any step with `gates`). It also refuses two such steps that set different board states, and a `when.output` naming a step the step does not need.
- A run ends when no step is pending. Once a step stops the run, nothing new launches; flying siblings record first. `failed` outranks `parked`.
- The host serializes every `next` and `record` on a run, so the shared `state.json` is written one transaction at a time. Agent work runs in parallel.
- Includes: the included steps' `needs` are prefixed like their ids; the first included step inherits the caller's `needs`; a `needs` naming the caller waits for all its expanded steps.

## Consequences

Independent steps overlap, and a run is faster. Linear workflows keep their behavior. Parallel steps share one worktree, so only read-only kinds may overlap. Loop bodies stay sequential. Stopped approvals and the resume checkpoint still read the first pending step in file order; a workflow that parks at an approval runs that approval alone.

## Adoption Impact

- [ADR-031](adr-031-workflows-package-and-hosts.md) is revised: `next` returns every ready step.
- [Workflow grammar](../../../knowledge/guidelines/collaboration/automation/workflow-grammar.md) documents `needs` and a worked example.
