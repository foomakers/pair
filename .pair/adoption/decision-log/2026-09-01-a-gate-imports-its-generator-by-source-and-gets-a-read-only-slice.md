# Decision: a quality gate imports the generator it checks by SOURCE path, and the generator hands it a read-only file-system slice

## Date

2026-09-01

## Status

Active

## Category

Convention Adoption

## Context

Story #416 adds the gate keeping `.pair/llms.txt` equal to what `generateLlmsTxt` emits.
Settled: it lives beside the sibling gates in `packages/dev-tools/src/quality-gates/`, and
compares the transform's output, per
[`2026-08-11-a-mirror-guard-compares-the-transform.md`](./2026-08-11-a-mirror-guard-compares-the-transform.md).
Open: the mechanism, with two risks.

1. **Reaching the generator.** It lives in `apps/pair-cli`; `@pair/pair-cli` publishes
   `dist/index.js` exporting only `version`, and `#registry` subpath imports are private.
   No exported route to `generateLlmsTxt` existed.
2. **Check must not become a fixer.** The check-only rule
   ([`2026-07-31-pre-push-gate-is-check-only.md`](./2026-07-31-pre-push-gate-is-check-only.md))
   is prose, and the module computing the expected index sits one import from
   `writeProjectLlmsTxt`, which would silently "fix" the drift the gate reveals.

DoD constraint: **one** definition of the index format; copying the generator or
re-deriving the format from the tracked file is out.

## Decision

**Two rules, adopted together.**

**1. A gate imports the artifact-producing code by SOURCE path, not through a package
entry point.** `llms-txt-drift-check.ts` does
`import { generateLlmsTxt } from '../../../../apps/pair-cli/src/registry/llms-generation'`:
one definition, a generator change surfaces immediately — no rebuild, publish or re-export.
Mechanical consequences:

- **`@pair/dev-tools` sets `"composite": false`.** Inheriting `composite` from
  `@pair/ts-config/base.json`, `tsc` rejected the import with `TS6059` (not under
  `rootDir`) and `TS6307` (not in the project's file list) — emit-time invariants, and
  `@pair/dev-tools` emits nothing (no `build` script, `ts:check` is `tsc --noEmit`, no
  tsconfig references it). Turning it off states the truth instead of bending `rootDir`.
  Rationale repeated in `packages/dev-tools/tsconfig.json`.
- `@pair/content-ops` is a **devDependency of `@pair/dev-tools`** though no dev-tools
  source imports it: the source import pulls `llms-generation.ts` into dev-tools' `tsc`
  program, and its sibling `writeProjectLlmsTxt` types against `FileSystemService`.
  Without it turbo has no `^build` edge from `@pair/dev-tools#ts:check` to
  `@pair/content-ops#build` and they RACE (observed). It orders `ts:check`, and only that.
- `ts-node`/vitest compile the imported source directly (relative path, not
  `node_modules`, which `ts-node` ignores).
- **The gate's script runs `ts-node -T` (transpile-only).** Type-checking the imported
  source at gate-run time made the verdict depend on whether a sibling package was built:
  `llms-generation.ts` imports `@pair/content-ops` TYPES that exist only in `dist/`;
  without `dist/`, `pnpm llms-index:check` died with `TS2307` and exit 1, whereas with `-T`
  it printed `✓ llms-index: .pair/llms.txt matches the generator`. Type-checking that
  source belongs to `ts:check` in both packages, which carries the `^build` edge. Rejected:
  a turbo task with `"dependsOn": ["^build"]` — it puts a repo-wide guard behind turbo's
  package-scoped cache (the stale-PASS trap `turbo.json` documents twice), needing
  `cache: false` or `$TURBO_ROOT$/.pair/**` inputs: more machinery than `-T`.

**2. Code invoked BY a gate takes the narrowest file-system capability it needs.**
`generateLlmsTxt`'s parameter changed from `FileSystemService` (30 members incl.
`writeFile`, `rm`, `chmod`) to `LlmsSourceFs`, a 3-method read-only interface (`exists`,
`readdir`, `readFile`) declared next to it. The gate passes its `readOnlyFileSystem`
adapter, with no write primitive. "This gate cannot write the file it judges" is a type
fact. Existing callers are untouched: `fileSystemService` satisfies it structurally.

## Alternatives Considered

- **`exports` map on `@pair/pair-cli`, import `@pair/pair-cli/registry`**: public API
  change on a published package (`"private": false`) and binds the gate to `dist/`, so it
  reports drift against the LAST BUILD. Rejected.
- **Keep the byte-equality guard where #216 put it**
  (`apps/pair-cli/src/registry/llms-index-conformance.test.ts`): satisfies AC1 only; raw
  string diff over a 400-line file (AC2 rejects it), no regeneration command, and a
  cacheable `turbo test` input, so a KB-only change replays a cached PASS. Replaced (the
  file keeps its non-drift assertions about what the generator must index).
- **Move `generateLlmsTxt` into `@pair/content-ops`** (`@pair/content-ops/kb-index`): no
  `composite` change, cleaner boundary. Rejected: consumed through `dist/`, so a
  standalone `pnpm llms-index:check` would judge the tree with a stale generator (safe
  only inside `pnpm quality-gate`, where `turbo ts:check` pulls `^build`). Revisit if the
  generator gains a second non-gate consumer.
- **Keep `composite`, widen `rootDir`** (`"rootDir": "../.."`): asserts something false
  (that the package emits) and leaves `TS6307` to silence. Rejected.
- **Re-implement the index format in the gate**: two drifting definitions. Rejected by DoD.
- **Keep `FileSystemService`, rely on the prose rule**: the story's strongest guarantee
  would rest on nothing enforceable.
- **Move `writeProjectLlmsTxt` to its own module** so the generator carries no
  `@pair/content-ops` type, dropping the devDependency: cleaner, but edits the
  install/update handlers and an existing test in a gate story. Deferred.

## Consequences

- A compile error in `llms-generation.ts` also reddens `@pair/dev-tools#ts:check` —
  intended coupling, confined to that module.
- The `@pair/content-ops` devDependency is **load-bearing for build ORDER, not
  resolution**; the module header points here.
- **`@pair/dev-tools` no longer participates in project references.** Cost lands when it
  acquires a `build` script: restore `composite` and deal with the source import (likely
  the `@pair/content-ops` route rejected above, then with a second consumer). The tsconfig
  comment says so.
- Dropping `composite` removes the compiler's objection to ANY cross-package source
  import from this package; the boundary is a convention. A second reach-in should be
  argued, not assumed legal.
- The reusable half: the next gate running production code over a tree it must not modify
  asks for a read-only slice.
- The REMEDY the gate prints (`pnpm llms-index:regen`, ADL
  [2026-09-03-a-gate-names-a-remedy-it-can-run.md](./2026-09-03-a-gate-names-a-remedy-it-can-run.md))
  reuses both halves (same source import, same `-T`) and declares its extra power as a
  separate two-method `LlmsIndexSink`, not by widening `LlmsSourceFs`: the checker has no
  write primitive; the writer is the only module in the folder that does.
- The relative import hardcodes a `../../../../apps/pair-cli/...` hop; moving either
  package breaks it loudly at compile time. `repo-root.ts` carries the folder's other hop.

## Adoption Impact

- `adoption/tech/way-of-working.md` — the Quality Gates section gains the `llms-index`
  gate (what it checks, the command, check-only).
- No `tech-stack.md` change: no new dependency enters the project. `@pair/content-ops` is
  an existing workspace package, newly declared by one more workspace member.
- No ADR: this changes no service boundary or architectural pattern — it is the
  convention for how a gate reaches the code it checks, and what capability that code is
  handed.
