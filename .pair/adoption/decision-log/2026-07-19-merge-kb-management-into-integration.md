# DDR: Merge Knowledge Base Management into the Integration & Process Standardization bounded context

## Status

Accepted

The [ownership revision](2026-12-11-domain-ownership.md) supersedes the generation-as-KB-author attribution below.

## Date

2026-07-19

## Context

- Bounded-context grouping in `adoption/tech/boundedcontext/`. Former **Knowledge Base Management** context declared `Subdomains Covered: RAG Infrastructure, UI Management (for KB)`: neither is registered (the catalog has five: Collaborative Workflow, Code & Documentation Generation, Adoption & Guidelines, How-To Knowledge, Integration & Process Standardization); "RAG Infrastructure" exists nowhere in Pair. Real content is technical: KB dataset, content distribution (flatten/prefix/symlink), local KB cache.
- **Hard to reverse**: re-splitting means re-establishing boundaries, data ownership, ubiquitous-language tables.
- **Surprising without context**: KB distribution under "Integration & Process Standardization" is a deliberate merge.
- **Rejected alternative**: keep Knowledge Base Management as a distinct Infrastructure context with a "no business subdomain" note. Heavy overlap (Integration already owned the "Bridge pattern to the canonical .pair/ KB" and "UI management" wording); a two-person team benefits from fewer contexts.

## Decision

The **Knowledge Base Management** bounded context is merged into the **Integration & Process Standardization** bounded context. The merged context:

- covers exactly one registered subdomain, **Integration & Process Standardization** (classification **Supporting** per the subdomain catalog) — its `Type` is therefore **Supporting**, not "Infrastructure" (which is not a subdomain classification and is dropped as a `Type` value);
- absorbs KB packaging/distribution (KB dataset, content distribution, KB cache) into its Business Scope, Data Ownership, Ubiquitous Language, and Quality Attributes, explicitly as infrastructure that distributes what the knowledge subdomains (Code & Documentation Generation, Adoption & Guidelines, How-To Knowledge) produce — owning no business subdomain of its own for that concern.

The invented subdomains "RAG Infrastructure" and "UI Management (for KB)" are removed. `knowledge-base-management.md` is deleted; the catalog goes from four context files to three.

## Consequences

### Benefits

- Every context maps only to registered subdomains; `Type` is Core/Supporting across all three contexts, mirroring the catalog.
- KB-distribution vs integration overlap removed; README and context files consistent.

### Trade-offs and Limitations

- The merged context is broad (external-tool integration, process standardization, KB distribution). If KB distribution grows into its own concern (e.g. Knowledge Service backend, #64/#66/#67/#68), re-split and supersede this DDR.

## Context Map Impact

- No change to `adoption/product/context-map.md` (it indexes the five subdomains, not bounded contexts, and did not reference the removed context).
- `adoption/tech/boundedcontext/integration-process-standardization.md`: `Type` Infrastructure → Supporting; absorbs KB packaging/distribution content (scope, ownership, ubiquitous language, quality attributes).
- `adoption/tech/boundedcontext/knowledge-base-management.md`: deleted.
- `adoption/tech/boundedcontext/README.md`: three contexts, populated entries, phantom `integration-infrastructure.md` link removed.
