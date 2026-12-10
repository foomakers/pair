# Decision: the CLI invocation name is `pair-cli`, not `pair`

## Date

2026-08-25

## Status

Active

## Category

Convention Adoption

## Context

Story #449 found two linked defects: every documented invocation — `apps/pair-cli/src/commands/*/metadata.ts` `usage`/`examples` (all ten commands), `apps/website/content/docs/reference/cli/{examples,workflows}.mdx` and `DEVELOPMENT.md` — tells the reader to run `pair <command>`, but `apps/pair-cli/package.json` declares only `"bin": {"pair-cli": "dist/cli.js"}`; no `pair` bin, alias or wrapper exists anywhere in the repo. `apps/website/lib/docs-staleness-check.ts`'s `INVOCATION_PREFIX` matches only the literal `pair-cli` prefix, so it never sees the `pair <cmd>` docs and lets them drift silently.

Which side is wrong is settled by evidence already in the repo:

1. `.pair/adoption/tech/infrastructure.md` documents the manual release artifact's contract as `bin/pair-cli` + `bundle-cli/index.js` + docs (see ADL [2026-08-12-manual-cli-artifact-types-are-optional.md](2026-08-12-manual-cli-artifact-types-are-optional.md)) — `pair-cli` is the shipped entry point.
2. `INVOCATION_PREFIX` was built to recognize `pair-cli` — the gate already treats it as the correct name.

## Decision

**`pair-cli` is the canonical, and only, CLI invocation name.** No `pair` bin alias will be added.

All ten `apps/pair-cli/src/commands/*/metadata.ts` `usage`/`examples` strings, and every documented example in `apps/website/content/docs/reference/cli/{examples,workflows}.mdx` and `DEVELOPMENT.md`, are renamed from `pair <cmd>` to `pair-cli <cmd>` (mechanical, no behavior change). `apps/website/content/docs/customization/organization.mdx` carries no invocation lines — only prose mentions of "pair" as the product name — so it is out of scope.

`docs-staleness-check.ts`'s `INVOCATION_PREFIX` is widened to flag a bare `pair <cmd>` invocation (no `-cli`) as an error in its own right, not merely to validate `pair-cli`-prefixed commands against the registry — otherwise a regression back to the wrong name would not be caught by the gate that exists for this class of defect.

## Alternatives Considered

- **Add a `pair` bin alias, keep the docs as-is**: rejected — nothing in the repo treats `pair` as a real entry point (no bin, no wrapper, no marketplace/plugin path exposing one); it would mean maintaining two invocation names for the same tool with no distinguishing purpose.
- **Do nothing (leave the ambiguity for the implementer)**: rejected — refinement removes this kind of open question before the story reaches `Ready`, and the evidence was already in `infrastructure.md`.

## Consequences

- `apps/pair-cli/package.json`'s `bin` field is unchanged (already correct).
- `docs-staleness-check.ts` and its test gain a new failure mode (bare `pair` invocation).
- A future shorter public alias must explicitly reopen this ADL rather than silently reintroducing `pair` in docs.

## Adoption Impact

- `.pair/adoption/tech/infrastructure.md` — already states the `bin/pair-cli` contract; adds one cross-reference line to this ADL, linking the CLI-invocation-naming fact and the release-artifact-contract fact.
- No change to `tech-stack.md` or `way-of-working.md`.
