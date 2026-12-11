# Integration & Process Standardization Context

> Type: **Supporting**

## Subdomains Covered

- Integration & Process Standardization

## Business Scope and Purpose

This context connects Pair to external systems and delivers authored content to its users. It owns protocol adapters, harness provisioning, release transforms, the KB cache and site publication.

## Relationships Between Bounded Context and Sub Domains

- **Integration & Process Standardization** supplies host and PM adapters and distributes the KB, workflow definitions and executable skill assets.
- Development Collaboration owns workflow coordination, stage dispatch and engine selection. Integration implements the external transport a host calls.
- Knowledge & Standards authors guidelines, operational instructions and shared configuration. Integration packages this material for install and publication.

## Integration Patterns

- Exposes unified APIs for builds, deployments, and notifications.
- Manages adapters for external tools and ensures technical interoperability.
- Implements release automation and tools that execute gates.
- Publishes and serves KB content (dataset release, content distribution, cache) to the other contexts.

## Data Ownership

- Owns adapter configurations, release automation and installation scripts. Workflow definitions are owned by Development Collaboration (Collaborative Workflow); this context distributes them.
- Owns the KB dataset, its distribution artifacts/metadata, and the local KB cache.
- **Ownership splits by concern, not by path.** This context owns the *packaging & distribution* of KB content — the dataset as a release artifact, the flatten/prefix/symlink transform, the `pair-cli update` mirror, and the cache. It does **not** own the content's *authoring*: guidelines and conventions are authored and owned by **Knowledge & Standards**, skills and workflows by **Development Collaboration**. A file under `packages/knowledge-hub/dataset/.pair/knowledge/**` is therefore *authored-by* its content subdomain and *distributed-by* this context — its co-location in the dataset directory is packaging, not content ownership. (Resolves the recurring "same edit lands in two bounded contexts" attribution ambiguity.)
- **The docs site is dissemination, and the same split applies.** `apps/website/**` is a separate deployable owned by this context as a *distribution channel*: its build/deploy pipeline, its routing/IA, and the `docs-staleness` gate. Route, render and publication changes belong to Integration & Process Standardization. The **facts** it renders — skill catalog rows, `N skills` / `N capabilities` counts, guideline prose — are *authored-by* the content contexts (**Knowledge & Standards** for guidelines/how-to, **Development Collaboration** for skills/workflows) and only *disseminated-by* this context. Corollary, load-bearing: those facts MUST be derived from the dataset (single source of truth), never hand-copied into `.mdx`; the derivation checks in `apps/website/lib/docs-staleness-check.ts` are the contract test of that derivation. Hand-maintained duplication of dataset facts in the site is a CRITICAL coupling defect (see the `$scope: full` dogfood triage in story #263).

## Team Alignment

- Managed by the core development team; may expand as integration and knowledge-distribution needs grow.

## Ubiquitous Language

| Term | Definition |
| ---- | ---------- |
| Quality gate | A configured check command (e.g., `pnpm quality-gate`) that must pass before commits |
| Bridge pattern | The mechanism that links AI tool directories (AGENTS.md, .github/) to the canonical .pair/ KB |
| Smoke test | End-to-end CLI release process validation (`pnpm smoke-tests`) |
| KB dataset | The packaged collection of knowledge files distributed as a release artifact |
| Content distribution | The pipeline that flattens, prefixes, and symlinks skills to AI tool directories |
| Agent harness | The CLI/TUI program that runs an AI coding session — reads project context, loads skills, holds a model connection, and executes it (pi, opencode, Claude Code in this framework) |
| Harness fitness | Whether a resolved harness can satisfy a project's declared access-path requirements (e.g. MCP), checked before any configuration write |
| Access path | The channel a skill uses to reach a tool's data — CLI (the portable baseline) or MCP (opt-in enrichment where a harness offers it) |
| Model provider | Who serves the model to a harness — direct (Anthropic, OpenAI, ...), an OAuth subscription, or a third-party gateway (e.g. opencode Zen/Go) |
| Workflow *(consumed)* | Owned by Development Collaboration. The versioned steps that Integration packages and distributes. |
| Engine *(consumed)* | Owned by Development Collaboration. The agent process selected for a workflow step. |
| Harness guide *(consumed)* | Owned by Knowledge & Standards. Instructions used when provisioning a harness. |
| KB cache | Local storage for downloaded KB artifacts, one slot per source identity: `~/.pair/kb/{version}/` for the official KB, `~/.pair/kb/external/{kind}-{hash}/` for every other source that needs materializing (only the remote-URL form keeps a `{label}`: `~/.pair/kb/external/url-{label}-{hash}/`; a `--source` directory is read in place and owns no slot) (see the [2026-08-11 ADL](../../decision-log/2026-08-11-kb-cache-slots-keyed-by-source-identity.md)) |

## Quality Attributes

- **Performance:** Quality gate execution under 30 seconds for cached builds; KB download with resume support; sub-second local cache hits
- **Scalability:** Pipeline supports multiple AI tool targets via symlink distribution; source-keyed KB cache prevents cross-version AND cross-source conflicts
- **Reliability:** Pre-commit hooks enforce gate compliance (no bypass without explicit override); SHA256 checksum validation on all downloaded KB artifacts
