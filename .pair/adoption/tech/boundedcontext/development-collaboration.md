# Development Collaboration Context

> Type: **Core**

## Subdomains Covered

- Collaborative Workflow
- Code & Documentation Generation

## Business Scope and Purpose

This context orchestrates the collaboration between developers and AI assistants, ensuring that workflow changes are immediately reflected in code and documentation generation. It maximizes business cohesion by grouping all activities that directly impact the development process and output quality.

## Relationships Between Bounded Context and Sub Domains

- **Collaborative Workflow** provides coordination logic, triggers, and context for development activities.
- **Code & Documentation Generation** consumes workflow events and standards, producing consistent code and documentation aligned with team practices.
- Changes in workflow directly affect code generation, ensuring synchronized evolution.

## Integration Patterns

- Consumes standards and best practices from the Knowledge & Standards Context.
- Supplies skill and workflow definitions to Integration & Process Standardization for distribution. A workflow host uses that context’s adapters to interact with external systems.

## Data Ownership

- Collaborative Workflow owns workflow YAML, coordinator state, engine selection and the stage-dispatch contract between interpreter and host. Code & Documentation Generation owns how validated inputs become deliverables and how a session revises them.

## Team Alignment

- Managed by the core development team for maximum autonomy and rapid iteration.

## Ubiquitous Language

| Term | Definition |
| ---- | ---------- |
| Workflow | Process steps composed by a logic the project can describe: a versioned YAML file of steps, run on a card. Full definition and related terms (step, kind, configuration, run, host) in [collaborative-workflow.context.md](../../product/subdomain/collaborative-workflow.context.md) (#641) |
| Engine | The agent process selected for a workflow step. The host launches it through the configured harness interface. |
| Generated artifact | Code or documentation produced from validated requirements and project context. |
| Agent harness *(consumed)* | Owned by Integration & Process Standardization. The CLI or TUI that runs an AI coding session. |
| Decision record *(consumed)* | Borrowed from Knowledge & Standards. A durable project decision consulted during validation. |
| Skill | An atomic, invocable unit of operational knowledge that an AI assistant executes |
| Adoption *(consumed)* | A project's committed choice of a practice, tool, or process, recorded as a delta over KB defaults. **Owned by Knowledge & Standards** (subdomain Adoption & Guidelines); workflows and skills here *read* adoptions, they do not define or own them. |

**Borrowed-term convention.** A term this context consumes but does not own is marked *(consumed)* and names its owning context, reusing that context's definition verbatim in substance. A term appears as owned in exactly one bounded context — an unmarked duplicate across two UL tables is a boundary defect, not a synonym.

## Quality Attributes

- **Performance:** Sub-second response for skill invocation and workflow state transitions
- **Scalability:** Single-team usage; no multi-tenant requirements
- **Reliability:** Idempotent skill execution — re-invocation produces consistent results
