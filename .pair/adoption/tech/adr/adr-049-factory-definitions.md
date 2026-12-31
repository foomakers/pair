# ADR-049: Factories as named workflow lines

## Status

Accepted

## Date

2026-12-24

## Context

[Story #920](https://github.com/foomakers/pair/issues/920) defines the project-level file a maintainer validates before starting a factory. A factory can run multiple lines against one repository.

## Options Considered

- Add selection and scheduling to each workflow. Reusing the same workflow with a different policy would require separate definitions.
- Keep named lines in a factory file. Each line references a reusable workflow and configuration.

## Decision

- Adopt `.pair/adoption/tech/factories/<name>.yaml`. `pair-cli factory validate <name-or-file>` accepts a path relative to the working directory or a name. Project files take precedence over shipped files. Pair ships the `default` factory, resolved by the CLI and never installed in the project ([decision](../../decision-log/2026-12-30-shipped-default-factory.md)). The knowledge base ships examples under `guidelines/collaboration/automation/factory-examples/`.
- Use the strict YAML 1.2 rules of [ADR-034](adr-034-workflow-configuration-files.md). `lines` is a nonempty map of lower-case names in declaration order. Every line references a `workflow`, optionally a `configuration`, and declares `on: manual` or `on: schedule`. Schedule fields belong to #928. The optional `steps` map uses IDs from the referenced workflow.
- A factory or line can declare `criteria`, `exclusions`, `order` and `maximum`. Each expression is a map with one key. `and` and `or` take a nonempty list of expressions. `not` takes one expression. `status`, `has`, `lacks`, `type`, `initiative`, `epic`, `root`, `assignee`, `risk` and `priority` take a nonempty list. Status uses `Draft`, `Ready`, `In Progress`, `Review` or `Done`. Risk uses `green`, `yellow` or `red`. Quote numeric-looking tracker IDs. Priority uses nonnegative integers, where zero is the highest priority. `closed-dependencies-only: true` requires all dependencies to be closed.
- A line's criteria replace the factory's criteria. Without either, use the filter of the line's configuration, then the workflow's. `order` resolves the same way. Exclusions take an expression identifying cards to remove. Factory exclusions remain in force when a line overrides criteria. Unreadable facts exclude the card, including under `not`. Ordering uses `priority`, `number`, `created` or `status`. `maximum` is a positive number of cards per start, including resumed cards. [ADR-043](adr-043-workflow-selection-and-resume-semantics.md) governs resume order.
- A line may declare `limits` with positive integers for `duration-minutes`, `token-budget`, `parallel` runs or `frequency-minutes` between starts. Workflows and configurations retain their own retry, timeout and rate-limit policy. #921 enforces factory limits.
- `fleet` is a group name or a nonempty map of label-value pairs. A step overrides its line, which overrides the factory default. #935 governs vocabulary and editing.

## Consequences

- `factory validate` checks the definition and references without starting a line or querying the backlog.
- A single workflow can serve multiple factory lines with distinct selection rules and operational limits.

## Adoption Impact

- [Architecture](../architecture.md#workflow-execution) records factory definition and ownership.
