# Knowledge & Standards Context

> Type: **Supporting**

## Subdomains Covered

- How-To Knowledge
- Adoption & Guidelines
- Development Tooling Standards

## Business Scope and Purpose

This context authors and maintains operational instructions, best practices, and process guidelines. It ensures that standards are consistently applied and that knowledge is easily accessible to all team members.

## Relationships Between Bounded Context and Sub Domains

- **How-To Knowledge** stores operational instructions and best practices, referenced by other contexts.
- **Adoption & Guidelines** defines and evolves standards, which inform the capture and application of knowledge.
- **Development Tooling Standards** maintains reusable lint, format, compiler and brand configurations used across packages. Integration owns the pipelines that run checks and publish packages.
- Standards changes trigger updates in operational knowledge, ensuring alignment.

## Integration Patterns

- Provides standards and best practices to Development Collaboration Context.
- Shares guidelines and instructions with Integration & Process Standardization Context for technical implementation and distribution.

## Data Ownership

- Owns authored KB articles, guidelines, catalog definitions, durable decision records, shared tooling settings and brand assets.

## Team Alignment

- Managed by the core development team, ensuring standards and knowledge evolve with project needs.

## Ubiquitous Language

| Term | Definition |
| ---- | ---------- |
| Guideline | A reusable standard or best practice documented in the knowledge base |
| How-to | An operational instruction describing *how* the assistant executes a given task, so the workflow is transparent and repeatable |
| Adoption | A project’s committed choice of practice, tool or process, recorded as a delta over KB defaults. |
| Decision record | An accepted architecture, project or domain decision (ADR, ADL or DDR) and its rationale. |
| Harness guide | Instructions for configuring and using a particular harness. |
| Adoption file | A project-specific record of a decision (architecture, tech-stack, way-of-working) |

## Quality Attributes

- **Performance:** No runtime constraints — consumed at development time by AI assistants
- **Scalability:** Grows with project complexity; file-based storage scales linearly
- **Reliability:** Content must be self-consistent — no broken internal references
