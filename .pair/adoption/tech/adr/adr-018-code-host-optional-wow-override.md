# ADR-018: Code Host as an Optional Way-of-Working Override, Linked by Text Convention

## Status

Accepted

## Date

2026-07-28

## Context

- `pm-tool` in `way-of-working.md` was read for both backlog operations (create/update item, labels, state, transitions) and code operations (branch, PR open/read/label, review, merge). On GitHub Projects the two coincide, so the conflation was invisible.
- It fails hard when the backlog lives where no repositories are hosted: Linear, Jira, `filesystem` (offline tracker, no branches or PRs). Story #236 adopts Linear + GitHub as the reference split case.
- Open questions: (a) how an item and its PR find each other across different systems; (b) whether PR state (draft / ready / approved / merged) and the pair review check are mirrored onto the board.
- Constraints: single-tool projects keep working byte-identically with **zero** new adoption content (`.pair/adoption` is delta-only, schema default lives in the KB, D21); routing rule grep-verifiable, not re-derived in each of ~40 skills; no dependency on a PM tool's proprietary VCS integration (tool-agnosticism, R2.12/R2.13).
- Precedent: ADR-011 (Canonical States + n-m State-Mapping Schema) — an optional `way-of-working.md` section whose absence is a valid, fully-specified configuration.

## Options Considered

### Option 1: Keep one tool field; let each skill infer the code host from context

- **Pros**: No schema change, nothing to migrate, shortest diff.
- **Cons**: Inference lives in 8+ PR-touching skills and drifts; not grep-verifiable; a Linear-only project silently routes PR-description edits and PR labels to a tool that has neither (no-ops, not errors); the accidental `gh` fallback becomes load-bearing undeclared.

### Option 2: Depend on the PM tool's native VCS integration, mirroring PR state onto the board

- **Pros**: No cross-linking work for skills; rich native UI; PR status visible on the card.
- **Cons**: **Rejected.** Per-tool proprietary integration becomes a hard prerequisite (violates tool-agnosticism; self-hosted/air-gapped setups can't comply); state duplicated across two systems with no single owner to reconcile when a write fails; mirrored PR states are not pair macrostates, so `## State Mapping` would need a second vocabulary. Native integrations may be *enabled*, never *depended on*.

### Option 3: Optional `code-host` field + text-convention cross-link, review check on the code host only (chosen)

- **Description**:
  1. `way-of-working.md` gains an optional `## Git Workflow` section with `code-host` and `base-branch` (default `main`). **`code-host` absent ⇒ the code host is the PM tool** (default for repository-hosting trackers); the same tool named in both fields is treated as omitted (no dual-write). A PM tool that **hosts no code** (`linear`, `jira`, `filesystem`) has no fallback: absent `code-host` HALTs before any PR operation with a setup pointer.
  2. The **PM↔code-host routing table** lives in exactly one KB file (`skill-conventions/way-of-working-pm-resolution.md`). Each skill states only *which side* an operation is on and points at the table.
  3. Item↔PR link is **text convention**, both directions: PR body carries `Refs: <issue-id>` (conditional PR-template slot, written by `/pair-capability-publish-pr`, read by `/pair-process-review` and `/pair-next`); PR URL is posted **back on the item as a comment**, never a body update (would overwrite the acceptance criteria). `/pair-capability-write-issue` exposes a non-destructive `$mode: comment` whose failures **warn instead of HALTing**, so a missing back-link never invalidates a valid PR.
  4. **No status mirroring.** Macrostate transitions happen on the PM tool; PR states live on the code host. The **pair review check registers on the code host only** (where it gates the merge); the board reaches the outcome through the linked PR reference.
- **Pros**: Zero footprint and byte-identical behavior for single-tool projects; one file to change if the split model changes; grep-verifiable routing (conformance test); works with any code host and any PM tool with a comment or link field; no duplicated state; unreachable declared code host fails loudly and idempotently (PM-side work not rolled back).
- **Cons**: Second resolution step for every PR-touching skill, plus a schema to learn; cross-link is only as good as the convention (a hand-edited PR body dropping `Refs:` breaks read-back); back-link needs a comment capability per PM tool (documented per implementation guide); split path verified by documentation plus content-assertion tests, not a live two-tool run.

## Decision

Adopt Option 3.

- `## Git Workflow` (`code-host`, `base-branch`) is an **optional** section of `way-of-working.md`, documented in the KB template and left unset by default. Absent ⇒ code host = PM tool for repository-hosting trackers; **required** for `linear` / `jira` / `filesystem`.
- `packages/knowledge-hub/dataset/.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/way-of-working-pm-resolution.md` is the **single source of truth** for code-host resolution, the routing table, section ownership (`## Git Workflow` owns where code lives and where a branch starts; `## Merge Strategy` owns how a PR ends), and the cross-linking convention.
- Cross-linking is **text convention in both directions** (`Refs: <issue-id>` in the PR body; PR URL as a comment on the item). Native PM-tool VCS integrations may coexist but no skill depends on one.
- **No PR-state mirroring onto the board**, and the pair review check registers **on the code host only**.
- `/pair-capability-write-issue` gains `$mode: comment` — the only sanctioned back-link mechanism through that skill — which is non-destructive and warns rather than HALTs; where it is not installed, `/pair-capability-publish-pr` writes the comment directly through the PM tool's implementation guide.
- **Back-link dedup is the caller's, not the writer's**: a comment has no identifier, so `$mode: comment` cannot be idempotent; `/pair-capability-publish-pr` therefore checks the item for a comment already carrying the PR URL and skips posting when it finds one. Without this the fix→re-publish loop would accrete one back-link per round.
- **Identifier equality is per product, not per spelling**: the resolution convention carries the canonical alias list (`github` ≡ `github-projects`, `azure-devops` ≡ `azure-repos`/`azure-boards`, `gitlab` ≡ `gitlab-issues`), so a project naming the same product in both fields always takes the single-tool path — never a prose assertion.

## Consequences

- **Positive**: single-tool projects are unaffected and configure nothing; Linear/Jira/filesystem adoptions become usable end-to-end; the routing rule is enforced by one conformance test file rather than by reviewer memory; adding a PM tool means writing an implementation guide (including its comment mechanism), never touching skill logic.
- **Negative / accepted**: an existing `linear`/`jira`/`filesystem` adoption receiving this change through `pair update` must declare `code-host` **once** before its next PR operation (or re-run `/pair-capability-setup-pm`, which backfills it) — the single one-time upgrade step this decision imposes, flagged in the schema, the resolution convention and the concept page; eight skills now carry a routing pointer they didn't need before; a hand-edited PR body can break the `Refs:` read-back; the split path ships verified by documentation + content assertions, **not** by a live Linear+GitHub cycle (no throwaway Linear workspace was available) — recorded as an accepted gap on story #236 and disclosed in PR #389 rather than silently left unchecked.
- **Follow-ups**: any new PM tool guideline must document its comment/link mechanism for the back-link; if a live two-tool walkthrough is later run, it validates rather than changes this decision.

## References

- Story #236 — code host separate from PM tool (WoW override); Epic #202 — canonical states, n-m mapping, DoR/DoD.
- [ADR-011](adr-011-canonical-states-state-mapping.md) — the optional-`way-of-working.md`-section precedent this ADR follows.
- [way-of-working / PM-tool + code-host resolution](../../../knowledge/guidelines/technical-standards/ai-development/skill-conventions/way-of-working-pm-resolution.md) — the routing table and cross-link convention this ADR ratifies.
- [linear-implementation.md](../../../knowledge/guidelines/collaboration/project-management-tool/linear-implementation.md) — the reference split-case PM guideline (`commentCreate` back-link).
- [Code Host vs PM Tool](../../../../apps/website/content/docs/concepts/code-host.mdx) — the user-facing explanation of this decision.
