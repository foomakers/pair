# Decision: A git-backed KB publishes its current version through `manifest.json` only

## Date

2026-08-20

## Status

Active

## Category

Convention Adoption

## Context

`pair kb-info --source <git url>` (story #291) resolves the "current" version of a git-backed KB by shallow-cloning it into a throwaway temp directory and reading a version out of the clone's root. A fallback from `manifest.json` to the repository's root `package.json` cannot be mirrored by the install side, and the two must agree. For a git KB whose root carries `package.json` and **no** `manifest.json`:

1. `pair kb-info --source <git url>` reports the `package.json` version as current.
2. `pair install --url <same git url>` → `resolveDatasetRoot`'s `git` case returns the cache slot (`~/.pair/kb/external/git-<hash>`), so `recordInstalledVersion` reads `readVersionFromDirectory(<slot>)` = `<slot>/manifest.json` (absent) ?? `~/.pair/kb/external/package.json` (never created) → `null` → **no marker is written**.
3. Every later `pair kb-info --source <git>` → `installed.version` `null` → `compareVersions` returns `unknown-installed` — never up-to-date, never drift, with nothing in the output pointing at the cure.

Making the install side agree would mean threading the source kind into `recordInstalledVersion`, a helper deliberately source-kind-agnostic and shared by registry, local, zip and git installs.

## Decision

**For a git source, only the repository root `manifest.json` is read. A root `package.json` is never consulted, even when present.**

- `readVersionFromRepoRoot` (`apps/pair-cli/src/commands/kb-info/version-resolver.ts`) is manifest-only. It also never looks at the PARENT directory — for a clone that parent is a throwaway temp root, so the sibling fallback would report `<temp-root>/package.json`.
- A git repository with no root `manifest.json` reports `available: false` with a reason that **names the cure**: `No KB version found at git source <url> (no manifest.json at the repository root — add one so install and kb-info report the same version)`.
- `readVersionFromDirectory` keeps its sibling `../package.json` fallback for the local/registry kinds, where `..` really is the owning KB package (the monorepo `packages/knowledge-hub/dataset` layout). The two readers are separate functions because the layouts differ.

The rule generalizes: **a read path may only report a version the write path can record.** Any future source kind must satisfy both halves before its resolution is widened.

## Alternatives Considered

- **Keep the `package.json` fallback and make `recordInstalledVersion` use repo-root semantics for a git cache slot.** Rejected for this story: it changes a helper shared by every install kind, on the write path (what a wrong version marker corrupts), to serve a KB shape with a one-line fix — adding a `manifest.json`. It stays available if adopters report git KBs that cannot ship a manifest.
- **Report the `package.json` version and warn.** Rejected: the warning appears on the read command while the loss happens on a later, separate `install`; and the check would still never say "up-to-date".
- **Derive the version from the pinned `#ref`** (the `remote` kind already regex-matches a version out of the URL). Not decided here — an open question on PR #444: a `#ref` fallback would still have to be recordable by `install` to be worth reporting.

## Consequences

- A git KB with only a root `package.json` moves from "reports a version, drift never resolvable" to "current version unavailable, with the reason". No user gains a false version.
- The canonical git-hosted KB layout must ship a root `manifest.json` to get drift visibility. Stated in `apps/website/content/docs/reference/cli/commands.mdx` (kb-info → Version Check Mode → Sources).
- The `install`/`kb-info` pair is consistent for every source kind: both read `manifest.json` first, and neither reports a version the other cannot record.
- **This decision SUPERSEDES the wording of story #291's AC3 and of its "Clone succeeds but the repo has no `manifest.json` and no sibling `package.json`" edge case**, both of which described the git version as also resolvable from a `package.json`. The card carries a pointer back to this ADL.

## Adoption Impact

No `adoption/tech/*` file changes: this is a CLI behavior contract, not a stack, architecture or process change.
