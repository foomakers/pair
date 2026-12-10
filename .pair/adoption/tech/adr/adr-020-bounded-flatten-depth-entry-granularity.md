# ADR-020: Bounded flatten depth — a registry's entry granularity, opt-in per registry

## Status

Accepted

## Date

2026-07-30

## Context

- Amends [ADR-005](adr-005-skills-infrastructure.md) §Key Design Choices #2 (Naming transforms) and its "Flatten/prefix" rationale bullet; ADR-005 otherwise stands, only the flatten *semantics for the `skills` registry* change.
- ADR-005 introduced `flatten` as "replace every directory separator with a hyphen" ("AI tools expect skills in flat directory structures"). Every source path was then `<category>/<name>`, so *every separator* and *the entry boundary* coincided. #238 generalized flatten/prefix across asset registries without considering paths deeper than the entry.
- Story #407 is where they stop coinciding. A skill with the Agent-Skills progressive-disclosure layout ships `process/review/references/deep.md`. Unbounded flatten installs it as `pair-process-review-references/deep.md` — a **sibling pseudo-skill directory** outside its skill, with the skill's `./references/deep.md` pointing at nothing and the sub-doc's `../SKILL.md` re-rooted into the dataset layout. Not hypothetical: third-party `agent-browser` ships `references/*.md`, and #313's direction is progressive disclosure for the pair corpus.
- The transform is **shared by every asset registry** (`knowledge`, `adoption`, `github`, `agents`, `skills`). Single-segment-entry registries are served correctly by full flattening, so redefining flatten globally would silently change registries with no defect.
- CLAUDE.md / `/pair-process-review` Step 2.3: a technical decision must be recorded; #407 flags this as ADR-worthy.

## Options Considered

### Option 1: Redefine `flatten` registry-wide as depth-1

- **Description**: flatten only the first separator everywhere; every registry preserves deeper structure.
- **Pros**: no new option; one semantic for the pipeline.
- **Cons**: wrong for `skills`, whose entry is TWO segments (`process/review`) — depth-1 installs `pair-process/review/`, not `pair-process-review/`. Silent behaviour change for every other registry, with no defect to justify it.

### Option 2: `preserveNested: true` (boolean — "flatten the entry, keep the rest")

- **Description**: a boolean meaning "stop flattening below the entry", entry inferred.
- **Pros**: no layout number in the caller; declarative.
- **Cons**: still has to *infer* where the entry ends — Option 3 in disguise plus a flag; "the entry" is what a generic path transform cannot know.

### Option 3: "the directory containing `SKILL.md` is the entry"

- **Description**: detect the entry structurally from a marker file.
- **Pros**: semantically sharpest — literally what "a skill" means; survives a category level being added or removed.
- **Cons**: leaks **skills-domain knowledge into a generic content transform** shared by four non-skill registries (`naming-transforms.ts` would have to know `SKILL.md`). Installed path would depend on file *content discovery*, not declared configuration — same source tree can install differently depending on which files exist; harder to validate ahead of a copy; must be re-derived in the mirror guards that reproduce the transform.

### Option 4 (chosen): `flattenDepth: <positive integer>`, opt-in per registry

- **Description**: explicit numeric depth on the registry config. The first `flattenDepth` segments are joined with hyphens; deeper segments are preserved as a real sub-path. Absent ⇒ unchanged, unbounded flatten.
- **Pros**: generic transform stays generic (pure path math, no marker-file knowledge); the layout fact lives in the config that already declares that layout (`source`, `prefix`, `targets`); opt-in leaves other registries unchanged; validatable before any file is copied.
- **Cons**: encodes a **registry-layout fact as a number in the caller** — adding or removing a category level in `.skills/` requires updating `flattenDepth` in step or the transform mis-flattens. Assumes every entry sits at the SAME depth, and `.skills/` already breaks that (`next/` is one segment, the other 39 are two), so a sub-directory under a registry-root skill is excluded by a loud failure (see Trade-offs). Mitigated by (a) validating a positive integer at the CLI boundary and throwing in `flattenPath` on an invalid value, so a typo fails loudly instead of degrading back into the defect, and (b) pinning the value in `SKILL_COPY_OPTS` against `config.json` with a test.

## Decision

**Adopt `flattenDepth` (Option 4): a positive-integer depth, declared per registry, bounding `flatten` to that registry's entry granularity. `skills` declares `flattenDepth: 2`. Every other registry omits it and keeps unbounded behaviour.**

Option 3 is the semantically better model, rejected on **coupling**, not correctness: the transform serves four registries with no notion of `SKILL.md`, and every consumer (including the two mirror guards that reproduce it) would inherit skills-domain knowledge. A declared number keeps the knowledge where the layout is declared. Option 1 is wrong for the very registry with the defect; Option 2 collapses into Option 3.

The **opt-in default** (absent ⇒ unbounded) keeps this a scoped fix, pinned by a regression-witness test asserting the unbounded result.

Corollary: once flatten is bounded, a sub-directory below the entry appears in the copy's directory mapping alongside real entries. It is **content, not an entry** — the skill-name map, skill link-path map and frontmatter `name:` sync all skip it (`isRegistryEntryPath`). Otherwise `references` gets registered as a *skill name* mapped to one arbitrary skill's sub-directory, and the `/references` token in an unrelated skill's body is rewritten.

## Consequences

### Benefits

- A skill may ship a nested `references/` (or any sub-dir); it installs **inside** the skill with both link directions intact.
- Non-skill registries are byte-for-byte unaffected; scoped by the absence of the option.
- An invalid depth fails loudly at config validation (`pair update`/`install`/`package`) and in `flattenPath`.
- A bounded flatten cannot produce a traversal-unsafe result: a `.`/`..` segment that would survive into the result is rejected rather than joined onto the destination root. Applied by SHAPE: the unbounded form's "safe by construction" argument (every separator becomes a hyphen) does not cover a single-segment path (no separator), so that case is rejected in both forms. Each form is checked exactly where its own output could carry a live `.`/`..`; they are deliberately NOT equally strict, since a preserved tail is live where a hyphenated segment is inert.

### Trade-offs and Limitations

- **The number is a duplicated fact.** `.skills/` layout depth is asserted in `apps/pair-cli/config.json` and mirrored in `SKILL_COPY_OPTS`; a pin test ties them, but a `.skills/` reorganization must still update the number deliberately.
- **Two flatten semantics coexist** (bounded for `skills`, unbounded elsewhere): the price of not changing registries with no defect; the regression-witness test documents the unbounded branch as intentional.
- Collision detection (`detectCollisions`) now compares sub-paths, not only top-level names. No change for the current corpus (no dataset skill dir deeper than two segments); a future nested-name clash surfaces as a sub-path collision message.
- **A deviation from the declared depth aborts the copy once the shape becomes ambiguous.** Neither guard fires on depth alone — each needs a second condition — so "wrong depth" is not by itself an error. The depth assumes a uniform layout; `.skills/` already bends it (`next/` is a ONE-segment entry, installed as `pair-next`, beside 39 two-segment ones). Rules as enforced:
  - **Too shallow** — *any* directory shallower than `flattenDepth` that holds files directly AND owns a sub-directory. Broader than "a registry-root skill cannot ship a sub-directory": it also rejects a **category directory with a file of its own** (`process/README.md` beside `process/review/`), because entry-vs-category is decided by "holds files directly" — the price of keeping marker-file knowledge (`SKILL.md`) out of a transform four non-skill registries share. The shape is unrepresentable either way: `next/references` has the same shape as the entry `process/review` and would install as sibling `pair-next-references/` — the defect back. Authors: giving `next` a sub-directory requires moving it under a category first, which **renames the installed skill users invoke**; a category-level file must move into a skill directory.
  - **Too deep** — a directory deeper than `flattenDepth` holding files whose nearest ancestor at the entry depth holds none (an entry too deep with nothing owning it as content). It would install under a directory with no entrypoint at its root, invisible to the skill loader.
- Both deviations are stated in `nested-sub-documents.md` as the convention's two exclusions, with the way out per shape. Too-deep is guarded twice: at copy time for a directory nothing owns, and statically over the dataset corpus by the skills conformance gate (`skills:conformance` fails on any `SKILL.md` below the entry depth) — because a `SKILL.md` inside a real skill's `references/` IS legitimately-shaped content for the copy-time guard and would install silently non-invocable.
- Mirror cleanup descends one level per preserved sub-path under a bounded flatten (a `references/` removed from the source would otherwise stay installed). Unbounded mirrors keep the previous top-level-only behaviour, gated on the option's presence. **ACCEPTED RESIDUAL:** the descent is reachable only under `behavior: 'mirror'`, and the only registry declaring `flattenDepth` today (`skills`) declares `behavior: 'overwrite'`, so on the live `pair update` path a `references/` deleted from the dataset stays installed — consistent with pre-existing `overwrite` semantics, which never deleted a whole skill directory either. Kept as forward-compatibility for a `skills` flip to `mirror` (or other registries adopting `flattenDepth`), covered by unit tests, NOT claimed as a live fix.

## Adoption Impact

- **`.pair/adoption/tech/adr/adr-005-skills-infrastructure.md`** — amended: Key Design Choice #2 and the "Flatten/prefix" rationale bullet point here for the bounded form; `config.json`'s registry entry gains `flattenDepth: 2`.
- **`.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/nested-sub-documents.md`** (new, plus its index row in that directory's `README.md`, and the `packages/knowledge-hub/dataset/` source of both) — the authoring convention this enables: a skill may ship a nested `references/` sub-dir, it installs inside the skill, relative links work both ways. Written generic/portable per that directory's Scope note, so it does not cite this ADR back.
- No change to `architecture.md`, `tech-stack.md`, or `infrastructure.md` — a transform semantic, not a stack or boundary decision.

## References

- Story: #407 · PR: #411
- Amends: ADR-005 (#98, PR #106) · introduced-by context: #238 (flatten/prefix across registries)
- Implementation: `packages/content-ops/src/ops/naming-transforms.ts` (`flattenPath`, `isRegistryEntryPath`), `apps/pair-cli/src/registry/{resolver,validation,operations}.ts`, `apps/pair-cli/config.json`, `packages/knowledge-hub/src/tools/skill-md-mirror.ts`
