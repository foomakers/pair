# ADR-042: Version process capability contracts

## Status

Accepted

## Date

2026-12-06

## Context

[#799](https://github.com/foomakers/pair/issues/799) defines what an installed provider must supply to a process before the project selects it. [ADR-012](adr-012-map-subdomains-contexts-process-to-capability.md) established caller-owned composition scope. The current composition tables identify built-in skills, while the actual call sites define input, output and absence behavior. A replacement needs the same behavioral contract.

## Options Considered

### Option 1: Match the installed skill by name

This keeps selection small. A name match leaves version, scope, required artifacts and failure behavior unchecked.

### Option 2: Compare versioned slot and provider declarations

The caller's declaration states the compatibility requirements. The installed skill or adapter declares the supported contract and provides evidence of its mapping. The process can reject incompatible choices before invocation. Authors maintain the contract with the call site.

## Decision

Adopt option 2. The [Provider contract](../../../knowledge/skills-guide.md#provider-contract) owns the declaration format and compatibility rules, following [ADR-010](adr-010-skill-authoring-effectiveness-standard.md). Omitted selection uses the built-in and the caller's documented absence handling. An invalid explicit selection stops before invocation. Execution failure or invalid required output stops the process at the slot.

Extend ADR-012's composition boundary with explicit provider binding. The process owns scope, sequencing, approvals, classification policy and completion gates. An installed adapter can translate inputs and outputs. A review assessment remains output-only in diff scope under [ADR-009](adr-009-assess-output-only.md).

## Consequences

- A maintainer can check a replacement against a named slot and exact contract version.
- Contract changes require coordinated updates to the declaration and any affected providers.
- [#800](https://github.com/foomakers/pair/issues/800) and [#801](https://github.com/foomakers/pair/issues/801) consume the convention for runtime selection and failure verification. [#802](https://github.com/foomakers/pair/issues/802) owns the installed-provider pilot.

## Adoption Impact

[Architecture](../architecture.md#skills-distribution) records the composition boundary. The canonical skills guide owns the contract, inventory and examples. Authoring, installation and review guidance link to it.
