# Decision: ship the `default` factory outside the installed adoption files

## Date

2026-12-30

## Status

Active

## Category

Convention Adoption

## Context

[#931](https://github.com/foomakers/pair/issues/931) ships the `pr` and `batch` lines. `pair-cli install` copies the dataset's adoption files with `behavior: add`. An installed copy of the factory would count as the project's own file and hide later shipped changes. The released CLI contains no dataset. `batch` also needs a merge without human approval, which the merge step refused.

## Decision

- Name the shipped file `default.yaml`. With no adopted factory, `factory run <line>` uses it instead of the `starter` example.
- Exclude that file from the adoption registry and bundle it with the CLI, like the capability provider maps. A project file with the same name replaces it entirely ([ADR-034](../tech/adr/adr-034-workflow-configuration-files.md)).
- Waive the approver at merge only when the run's frozen workflow declares no `approval` step. Review and gate must still cover the merge head. A declared approval that was skipped or has no approver refuses the merge ([ADR-036](../tech/adr/adr-036-no-hidden-rules-approvals-and-gates-are-steps.md)).

## Alternatives Considered

- **Install the file and compare its content with the shipped one**. After an update the old copy would differ and read as a project file.
- **Move the presets into `factory-examples/`**. The story places them beside the shipped workflows.

## Consequences

- Shipped changes to `default` reach projects with a CLI update.
- A knowledge base from another source cannot install its own `tech/factories/default.yaml`. It can use another name.

## Adoption Impact

- [ADR-049](../tech/adr/adr-049-factory-definitions.md) names the shipped factory.
