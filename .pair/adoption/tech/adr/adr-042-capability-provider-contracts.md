# ADR-042: Version process capability contracts

## Status

Accepted

## Date

2026-12-06

## Context

[#799](https://github.com/foomakers/pair/issues/799) defines what an installed skill or adapter must supply to a process when a provider binds it to a slot. [ADR-012](adr-012-map-subdomains-contexts-process-to-capability.md) established caller-owned composition scope. The current composition tables identify built-in skills, while the actual call sites define input, output and absence behavior. A replacement needs the same behavioral contract.

## Terms

- **Capability slot** is a named call in a Pair process, such as `review.assess-coupling`.
- **Capability contract** is the versioned interface owned by the process for one slot. It specifies scope, inputs, required outputs and failure behavior.
- **Capability provider** is a named map from slots to installed skill or adapter entry points. The built-in `default` provider maps slots to the current Pair skills. A project can choose a provider that binds a subset of slots. Provider selection applies to capability calls.
- **Adapter** is an optional binding implementation that translates a slot's inputs and a skill's results across their interfaces. Its binding must still satisfy the slot contract. An adapter may use versioned prompts for mapping. Pair validates required results against the contract.

## Options Considered

### Option 1: Match the installed skill by name

This keeps selection small. A name match leaves version, scope, required artifacts and failure behavior unchecked.

### Option 2: Bind slots through a named capability provider

The caller declares the compatibility requirements. The provider selects an installed skill or adapter. That entry point declares the supported contract and provides evidence of its mapping. The process can reject incompatible choices before invocation. Authors maintain the contract with the call site.

## Decision

Adopt option 2. The [Provider contract](../../../knowledge/skills-guide.md#provider-contract) owns the declaration format, binding precedence and compatibility rules, following [ADR-010](adr-010-skill-authoring-effectiveness-standard.md). A slot omitted from the selected map can still use a project per-slot override. When the shipped default wins and its built-in entry point is absent, use the caller's documented absence handling. An invalid explicit selection stops before invocation. Execution failure or invalid required output stops the process at the slot.

Extend ADR-012's composition boundary with explicit provider binding. The process owns scope, sequencing, approvals, classification policy and completion gates. An installed adapter can translate inputs and outputs. A review assessment remains output-only in diff scope under [ADR-009](adr-009-assess-output-only.md).

## Consequences

- A maintainer can check a replacement against a named slot and exact contract version.
- Contract changes require coordinated updates to the declaration and any affected providers.
- [#800](https://github.com/foomakers/pair/issues/800) and [#801](https://github.com/foomakers/pair/issues/801) consume the convention for runtime selection and failure verification. [#802](https://github.com/foomakers/pair/issues/802) owns the installed-provider pilot. [#811](https://github.com/foomakers/pair/issues/811) adds named YAML maps using the workflow resolution convention. [#812](https://github.com/foomakers/pair/issues/812) adds optional prompt-based adapters per binding.

## Adoption Impact

[Architecture](../architecture.md#skills-distribution) records the composition boundary. The canonical skills guide owns the contract, inventory and examples. Authoring, installation and review guidance link to it.
