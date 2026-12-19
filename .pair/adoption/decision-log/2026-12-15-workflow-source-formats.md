# Decision: Keep one workflow format and separate it from execution

## Date

2026-12-15

## Status

Active

## Category

Convention Adoption

## Context

[Epic #641](https://github.com/foomakers/pair/issues/641) extends Pair's workflow grammar. [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec/blob/b1eb020dfc8de1c475c6bfdc8d2a9b6274370785/SPEC.md#53-blueprint-factoryyaml--blueprint) also describes workflows in YAML. [Warp transitions](https://docs.warp.dev/factories/blueprints/routes/) ask a worker to choose the first matching prose condition. Pair evaluates conditions on individual steps against validated results. Several steps can match. Translating between the two can change which checks run.

## Decision

Keep Pair YAML as the only supported workflow source. Require a validated execution plan independent of the source grammar. Resolve syntax and shorthand before execution, retain source locations for diagnostics and reject unsupported behavior before dispatch. Apply the same semantic checks to every plan.

## Alternatives Considered

- **Migrate to Warp now.** Describing a typed result or a merge check in prose would weaken enforcement.
- **Support both formats now.** A second parser would also require rules for semantic routing, recovery and unsupported features without a concrete consuming workflow.

## Consequences

[Story #847](https://github.com/foomakers/pair/issues/847) tracks the refactoring within the existing [interpreter and host boundary](../tech/adr/adr-031-workflows-package-and-hosts.md). Dry-run and execution must use the same plan. Resume must use the frozen plan and recorded decisions. Keep the existing engine and defer any adapter registry or Warp implementation.

Revisit a second format when a real workflow needs it. Demonstrate equivalent routing, failures, approvals and resume, or report unsupported constructs before launch. Never silently replace a required check with a prompt.

## Adoption Impact

[Workflow execution](../tech/architecture.md#workflow-execution) records the current format and the target boundary for #847.
