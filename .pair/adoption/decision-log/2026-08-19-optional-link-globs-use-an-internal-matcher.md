# Decision: kb-validate's optional-link globs are matched by an internal matcher, not a new runtime dependency

## Date

2026-08-19

## Status

Active

## Category

Library Choice

## Context

Story #188 gives `pair kb-validate` declarative optional link patterns
(`link_validation.optional_link_patterns` + `--optional-link-patterns`), so a KB validated in
isolation stops failing on relative links into a codebase that is not checked out beside it.
That requires glob matching, which the CLI did not have: registry `include` entries are folder
entries matched by PATH SEGMENT — `buildCopyOptions` (`registry/operations.ts`) turns each into a
`folderBehavior` key `<source>/<entry>`, and `resolveBehavior` (`content-ops/ops/behavior.ts`)
resolves it by exact key then by truncating the path to successive ancestors — not globs, so
there was nothing to reuse.

The story's technical analysis proposed `picomatch` or `minimatch` and left the choice to
implementation. `@pair/pair-cli` is **published to npm** (`apps/pair-cli/package.json`,
`publishConfig.access: public`) with six runtime dependencies, none of them a
transitive-heavy utility; every dependency added is installed by every consumer of the CLI
and is a supply-chain surface to track. The matching surface needed is small and fixed:
`**`, `*`, `?`, `[abc]`, anchored, on short POSIX path strings — no brace expansion, no
extglob, no `!` negation, no filesystem walking (done by the registry layer; the patterns
only classify a path string).

## Decision

Optional-link glob matching is implemented **inside the CLI**, in
`apps/pair-cli/src/commands/kb-validate/glob-match.ts` (~160 LOC plus comments, white-box
unit-tested in `glob-match.test.ts`), and **no glob library is added to the tech stack**.

The module compiles each pattern to segments of tokens and matches them with a two-pointer
wildcard algorithm — **not** a `RegExp`: `[z-a]` (range out of order) makes `new RegExp`
THROW, and adjacent `.*` groups backtrack catastrophically (`**a**a**a**b` against a
65-character path did not finish in two minutes) — structural failure modes that abort a run
the feature exists to keep alive. The two-pointer matcher cannot throw and is O(n·m);
patterns it cannot compile — unterminated character class, out-of-order range (and a blank,
which the CLI flag parser and the config reader both drop first, so that branch guards direct
callers of the module) — are reported to the caller, so a config typo degrades to a warning
rather than aborting the run (warned under `--strict` too, where the matchers are discarded
but the diagnostic still matters, CI being where `--strict` runs).

Also decided:

- **A pattern is matched against the resolved form of every link, and additionally against the
  written form when that written form is a genuine SPELLING of the same resolved target.** The
  resolved form (relative to the KB root, `apps/x.ts`) is always a candidate; the form as written
  (`../../apps/x.ts`) is a candidate only when stripping its leading `../` segments yields exactly
  the resolved form — i.e. the `../` climb lands on the KB root — or when the resolved form itself
  leaves the KB tree, where the written form is the only stable spelling (for a target outside
  the KB the `../` depth varies with the source file's depth while the resolved form does not).
  Two weaker gates are rejected: matching the written form unconditionally lets `apps/**`
  (meaning "KB-root-relative `apps/`") silence `[x](apps/x.md)` written deeper in the KB and
  resolving INSIDE it; gating merely on a leading `../` is DEPTH-BLIND and lets `../../apps/**`
  silence `[x](../../apps/y.md)` from `.pair/knowledge/a/b/`, which resolves to
  `.pair/knowledge/apps/y.md` — inside the KB. Both downgrade a genuinely broken internal link
  to a warning. First match wins, so overlapping patterns still produce exactly one warning.
- **Matching is pure string work.** Nothing in the matcher touches the filesystem, so an
  optional pattern can never widen what `kb-validate` reads outside the KB root.

## Alternatives Considered

- **Add `picomatch` (or `minimatch`) as a runtime dependency**: rejected for now. It buys
  brace expansion and extglob this feature does not use; the pnpm catalog would gain an entry,
  and every consumer a transitive install, to replace ~160 lines with fully specified behavior.
  The matcher's API (`compileOptionalLinkPatterns` / `matchesAnyPattern`) is the swap seam: a
  second or third consumer needing real glob semantics is the trigger to revisit — "not yet",
  not "never".
- **Simple prefix matching (`startsWith`), as the story allowed for an MVP**: rejected. The
  configured value would look like a glob (`../../apps/**`) but behave like a prefix, and
  `apps/*` vs `apps/**` would be indistinguishable — a syntax that lies about itself.
- **`path.matchesGlob` from Node**: rejected. Experimental at the project's supported Node
  range, so it would pin the CLI's minimum runtime to an unstable API.

## Consequences

- No change to `tech-stack.md`: this story adds no dependency.
- `glob-match.ts` is production code with its own unit tests; the supported syntax is documented
  in the module header and in the CLI reference (`kb-validate` → Optional link patterns), which
  states the anchoring and the two matched forms and is the contract.
- Unsupported constructs (`{a,b}`, extglob, leading `!`) are matched **literally** rather than
  rejected: no match, no error, not classified as malformed, so nothing warns. The CLI
  reference states this, and that a pattern containing a comma cannot travel through the
  comma-split CLI flag.
- `**` matches **zero or more** segments when it is a whole segment (`a/**/b` matches `a/b`,
  `**/apps/**` matches `apps/x.ts`, `apps/**` matches `apps` itself), and means `*` when it is not
  (`a**b` cannot cross `/`).
- **This is NOT minimatch parity.** Measured against `minimatch@10.1.2` over a 20 × 20
  pattern/candidate grid: 36 divergences, every one MORE permissive than minimatch
  (ours=true / minimatch=false), in three families:
  1. a trailing `/**` also matches the **directory itself** (`apps/**` ∋ `apps`, `**/b/**` ∋ `b`,
     `a/b`, `a/x/b`, `a/x/y/b`) — deliberate: `apps/**` reads as "anything under apps, apps
     included";
  2. `**` **traverses `..` segments** (`**`, `**/apps/**`, `**/x.ts` all match `../../apps/x.ts`),
     which minimatch's globstar refuses — `..` is the shape these patterns are written for,
     since the tolerated links point out of the KB;
  3. redundant spellings of the same anchored path are collapsed on BOTH sides — a leading `/`
     or `./`, a trailing `/`, repeated `/` — so `/apps/**`, `./apps/**` and `apps/**` are one
     rule and `apps/` is `apps`, where minimatch keeps them distinct. Otherwise those spellings
     compile into an empty segment that matches NO candidate, and an inert pattern is not
     "malformed", so nothing warns (`/apps/**` is how an absolute internal link is written).

  The risk: a maintainer assuming minimatch writes a BROADER rule than intended and can silence
  a genuinely broken link, with no diagnostic (a too-broad pattern is not "malformed"). All
  three are pinned by `glob-match.test.ts` and stated in the CLI reference's syntax list.
- **Story #188's business rule "patterns use glob syntax consistent with existing `include`
  patterns in `pair.config.json`" is knowingly NOT met, and the deviation is accepted here.**
  `include` entries interpret no wildcard (exact `folderBehavior` key, then ancestor
  truncation), so there is no existing glob syntax to be consistent with, and segment/prefix
  matching under glob-looking values is the "syntax that lies about itself" rejected above.
  What ships is a project-defined syntax with the disclosed risk above.
- Matching cost is bounded by construction (two-pointer, single backtrack anchor at each level),
  so no pattern an operator can write can hang `kb-validate` in CI.

## Adoption Impact

- No adoption file changes: the tech stack is unchanged and this is a scoped implementation
  choice, recorded so a reviewer does not re-litigate "why not picomatch" from the diff alone.
