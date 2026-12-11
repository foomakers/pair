# DDR: Borrowed-term marking in UL tables + the docs site as a dissemination channel

## Status

Accepted, with clause 2 partially superseded.

The [ownership revision](2026-12-11-domain-ownership.md) extends the borrowed-term convention and supersedes clause 2’s unmapped classification. The site’s pipeline, routing and staleness gate now belong to the Integration & Process Standardization subdomain (Supporting).

## Date

2026-07-25

## Context

Two boundary-documentation defects in `adoption/tech/boundedcontext/` surfaced in PR #381 (story #263, coupling-balance guideline + `assess-coupling`):

1. **Duplicate owned term.** `development-collaboration.md` declared `Adoption` in its UL table ("a recorded decision about which practice, tool, or pattern the project follows") while `adoption/product/context-map.md` assigns it to the **Adoption & Guidelines** subdomain and `knowledge-standards.md` owns `Adoption file`: one term *owned* in two contexts with two definitions. Development Collaboration legitimately touches adoptions (skills read them), so deleting the row loses information.
2. **Unattributed deployable.** `apps/website/**` maps to no registered subdomain; the "ownership splits by concern, not by path" rule was scoped to `packages/knowledge-hub/dataset/.pair/knowledge/**`. The PR's `$scope: full` dogfood found *website ↔ knowledge-hub dataset* the repo's single **CRITICAL** coupling: skill-catalog rows and `N skills` counts hand-copied across ~10 `.mdx` files. Same defect seen from two sides: nothing declared the site's facts derived rather than authored.

**Hard to reverse:** ownership rules are cited by every later bounded-context analysis and by `/pair-capability-assess-coupling`.

**Rejected alternative for (2):** register a new subdomain (e.g. "Documentation & Dissemination"). The site produces no knowledge of its own; a subdomain would legitimise the duplication, and the catalog favours fewer contexts for a two-person team.

## Decision

1. **Borrowed-term convention.** A term a context consumes but does not own is marked *(consumed)* in its UL table and names its owning context, reusing the owner's definition in substance. A term is *owned* in exactly one bounded context; an unmarked duplicate across two UL tables is a boundary defect, not a synonym. Applied: `development-collaboration.md` now lists `Adoption *(consumed)* — owned by Knowledge & Standards (Adoption & Guidelines)`.
2. **The docs site is a dissemination channel, and "splits by concern" extends to it.** `apps/website/**` is owned by **Integration & Process Standardization** as a distribution channel (build/deploy pipeline, routing/IA, the `docs-staleness` gate) and, under the original decision, mapped to no business subdomain (superseded as noted above). The facts it renders — catalog rows, skill/capability counts, guideline prose — are *authored-by* the content contexts (Knowledge & Standards for guidelines/how-to, Development Collaboration for skills/workflows) and only *disseminated-by* Integration.
3. **Load-bearing corollary.** Those facts MUST be derived from the dataset, never hand-copied into `.mdx`. The derivation checks in `apps/website/lib/docs-staleness-check.ts` are the contract test of that derivation; hand-maintained duplication of dataset facts in the site is a CRITICAL coupling defect. Makes PR #381's rebalance (Check 2c — catalog row *content* single-sourced from dataset SKILL.md frontmatter) the enforced norm.

## Consequences

### Benefits

- Docs-site PR attribution is deterministic.
- UL collisions detectable by inspection: an unmarked duplicate term is a defect.
- The rule names the derivation contract forbidding hand-copied dataset facts.

### Trade-offs and Limitations

- Prose-enforced, not gate-enforced: no test asserts `(consumed)` markers stay accurate or that a new `.mdx` fact is derived; nothing reads `boundedcontext/*.md` programmatically. A conformance check is a candidate follow-up if drift appears.
- Integration & Process Standardization grows broader (integration + process + KB distribution + site dissemination); same limitation as DDR `2026-07-19-merge-kb-management-into-integration.md`; if dissemination grows its own concern, re-split, superseding both DDRs.

## Context Map Impact

- No change to `adoption/product/context-map.md` — it indexes the five registered subdomains, and no subdomain is added or removed.
- `adoption/tech/boundedcontext/development-collaboration.md`: `Adoption` re-marked as a consumed term + borrowed-term convention stated under the UL table.
- `adoption/tech/boundedcontext/integration-process-standardization.md`: Data Ownership gains the docs-site dissemination bullet and the derivation corollary.
