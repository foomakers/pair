# Decision: `pair update` deletes what a mirror no longer ships — bounded by the copy, and never silently

## Date

2026-08-13

## Status

Active

## Category

Tooling Preference

## Context

Two registries in `apps/pair-cli/config.json` declare `behavior: "mirror"` over a directory — `knowledge` (`.pair/knowledge/**`) and `github` (`.github/agents/**`). "Mirror" means the installed tree is a copy of the dataset: what the dataset drops, the target drops.

`pair update` never did the second half. Measured on the #393 branch: for a mirror registry the install goes `doCopyAndUpdateLinks` → the CLI-local `copyDirectory` (`apps/pair-cli/src/registry/operations.ts`) → `copyDirHelper`, a pure source→target copy that deletes nothing. `handleMirrorCleanup` (`packages/content-ops`, recursive and ownership-bounded) was reachable **only** from the library's own `copyPathOps` / `movePathOps` — not from the CLI. Orphans planted at the top level and nested under `.pair/knowledge/**` survived a real `pair update --source ./packages/knowledge-hub/dataset --offline`; the two how-to guides dropped from the dataset in #246 (superseded by ADR-012) were still installed at this repo's root ~5 months later, advertised by `.pair/llms.txt`, until removed by hand — while four unit tests calling the helper directly made the defect look fixed.

Whether the **tool** should do that removal was the OPEN RESIDUAL of [the mirror-guard ADL](./2026-08-11-a-mirror-guard-compares-the-transform.md) (PR #421). Two preconditions hold:

1. **The documentation half is settled.** `customization/templates.mdx:154`, `customization/team.mdx:25` and `reference/kb-structure.mdx:113` all state that a consuming project's `.pair/knowledge/` is registry-owned and overwritten; `getting-started/quickstart-org.mdx:16` addresses the **central KB repository**, where that tree is authored source, and says so explicitly.
2. **The delete has bounds.** The cleanup receives the copy's own ownership context (`exclude` / `excludeRoot`, `folderBehavior` / `defaultBehavior` / `datasetRoot`) and asks one predicate — "would the copy install this?" — before removing **or** descending.

What remains is behavioral: wiring cleanup starts destroying files that every install to date has taught adopters survive.

## Decision

**`pair update` performs mirror cleanup on the path it actually takes.** `handleMirrorCleanup` is exported from `@pair/content-ops` and invoked from the CLI's registry `copyDirectory` before the copy, for every registry that mirrors **any** path. Five properties are part of the decision, not implementation detail:

1. **The wire is where the CLI copies, not where the library copies.** The defect class this closes is "the helper is correct and nothing calls it", so the tests that pin it go through `doCopyAndUpdateLinks` — the function the CLI invokes — and were injection-verified RED with the wire removed. A test that calls the helper directly cannot see this class of bug.

2. **Cleanup receives the SAME ownership context object as the copy.** Not an equivalent one, the same one: cleanup and copy can then never disagree about what the registry owns. An `exclude`d path, or one whose resolved behavior is `add` or `skip`, is neither deleted nor descended into. A destructive step may delete only what the copy step would install — the general rule recorded in the mirror-guard ADL.

3. **Every deletion is a WARN, not an info line.** This is the one place `pair update` removes from the target tree, and a deletion the operator cannot see in the output is indistinguishable from data loss — so the line names the path and where customization belongs:

   ```text
   ⚠️ Mirror: removed .pair/knowledge/how-to/04-how-to-define-subdomains.md (not in the source; customize via .pair/adoption/)
   ```

4. **The gate reads the EFFECTIVE behavior, never the raw `defaultBehavior`.** `buildCopyOptions` rewrites `defaultBehavior` to `'skip'` for a mirror registry that declares `include`, moving the mirror into `folderBehavior` — the shape of the shipped `github` registry (`include: ["/agents"]`). A gate on `options.defaultBehavior === 'mirror'` covers `knowledge` and silently skips `github`: a retired `.github/agents/*.agent.md` would stay installed forever. The gate is the named `mirrorsAnyPath(options)` predicate, pinned by a test that builds the options from the verbatim `github` config through `buildCopyOptions` — a hand-built options literal cannot show the defect.

5. **A failed source read is not an empty source.** Reading the source side as `readdir(srcPath).catch(() => [])` classifies **every** owned entry of the target as "absent from the source" and removes it recursively, each announced as `⚠️ Mirror: removed … (not in the source)`: one `EACCES`/`EPERM`/`EIO`/`EMFILE` on `<dataset>/.pair/knowledge/how-to/`, or a subdirectory that goes unreadable mid-run, would take out the installed subtree of an adopter's project. So the two cases are split by errno: **`ENOENT` keeps the delete semantics** (the source directory is genuinely gone, so its target goes too — that is what mirroring means), while **any other failure, including one carrying no errno, skips cleanup for that directory only**, with a WARN naming the path and the code, and the copy proceeds:

   ```text
   Mirror: skipped cleanup of <dest dir> — could not read source <src dir> (EACCES)
   ```

   Abstaining leaves stale files that the next successful run removes; guessing destroys files no run can bring back. The root guard (`fsService.exists(srcPath)` in `doCopyAndUpdateLinks`) does not cover this: it checks one directory, and the walk descends into all of them.

Because this is visible to every adopter on their next update, it ships with a migration entry (Adoption Impact), not only a changelog line.

## Alternatives Considered

- **Leave cleanup library-only.** Rejected: it makes `behavior: "mirror"` false on the only path adopters use and makes every removal a manual act by someone who first has to notice (~5 months on our own repo). The bidirectional guard *detects* orphans, but lives in this repository; an adopting project has no such gate.
- **Delete silently, with the pre-existing `info` log.** Rejected: an unannounced deletion under `.pair/knowledge/` is indistinguishable from corruption (property 3).
- **Ship a `--dry-run` / `--no-clean` flag with it.** Deferred rather than rejected. The WARN line plus the migration page's snapshot step gives the operator a record and a recovery path without a CLI surface and a second code path. The bound is one predicate, so a dry-run mode is a small addition if adopter reports call for one.
- **Prompt interactively before each deletion.** Rejected: `update` runs unattended in scripts and CI, where a prompt is either a hang or an implicit yes.
- **Propagate an unreadable source instead of skipping it** (property 5). Rejected: a single transient `EMFILE` deep in the tree would abort the whole update, leaving the installation half-written — worse than stale files surviving one run. Skipping also reports the failure per directory rather than as a stack trace naming the entry point.
- **Restrict cleanup to files the dataset once shipped (an install manifest).** Rejected as a larger, separate design: the project has no per-install manifest, and inventing one here would silently redefine what "mirror" means. The documented contract already says the tree is not the adopter's to author in; `.pair/adoption/` (`behavior: "add"`, never overwritten, never cleaned) is the place that is.

## Consequences

- **Adopter-visible behavior change.** A file an adopting project added under `.pair/knowledge/**` or `.github/agents/**` — or edited there and since retired upstream — is removed on the next update, where before it survived indefinitely.
- **The blast radius is exactly the copy's.** Verified by execution against a temp project: one run with orphans planted in both mirror trees produced ⚠️ removals under `.pair/knowledge/` (top-level and nested) **and** `.github/agents/`, while logging `left … untouched (not owned by the registry)` for `.github/workflows/` and `.github/ISSUE_TEMPLATE/`, whose files survived — the `github` registry's `include: ["/agents"]` narrowing resolves the rest of `.github/` to `skip`. Both halves are needed as evidence: checking only the *survivors* is equally consistent with cleanup never having run for that registry. `adoption` (`behavior: "add"`) and `skills` (`overwrite`) are untouched by this change.
- **`handleMirrorCleanup` and `MirrorCleanupOwnership` are public API of `@pair/content-ops`**, exported for the CLI; the export carries a comment stating why.
- **Detection and deletion agree.** `assertNoOrphanedMirrorEntries` sweeps this repository's own mirrors for orphans; the tool removes on the next update what that guard reports.
- **A swallowed error on a destructive path is a bug, not defensive coding.** The test `should handle source directory read errors gracefully` asserts the split — `ENOENT` still removes, `EACCES` leaves the target intact and warns — plus a case for an error with no errno, one for a nested unreadable directory whose readable siblings are still cleaned, and a `doCopyAndUpdateLinks` case pinning the guarantee where the destructive wire lives. `InMemoryFileSystemService.readdir` rejects with `code: 'ENOENT'` like node's, so the double cannot fake that split.
- **Regression risk moves to the ownership predicate.** Everything that keeps this from deleting adopter content sits in one function; widening its recursion without widening its bounds is the failure mode, pinned at both levels (six ownership cases in `path-operation-helpers.test.ts`, four CLI-path cases in `operations.test.ts` — the fourth building its options through `buildCopyOptions` from the real `github` config).
- This record, like its sibling, deliberately writes short skill names without a leading slash: `.pair/adoption/**` is inside the reference rewriter's scope.

## Adoption Impact

- `apps/website/content/docs/migrations/v0.4-to-v0.5.mdx` — new "Changed" section (`pair update` now deletes what the KB no longer ships), idempotent prompt step 4 (snapshot the mirror trees into `.pair/working/` **before** the update, reconcile, re-home), and three verify items reconciling the ⚠️ lines against that snapshot; prompt scope widened to `.pair/adoption/` **and** `.pair/working/`.
- `apps/website/content/docs/migrations/index.mdx` — the v0.4 → v0.5 row names the deletion.
- [`2026-08-11-a-mirror-guard-compares-the-transform.md`](./2026-08-11-a-mirror-guard-compares-the-transform.md) — its OPEN RESIDUAL is closed and points here; its "changes nothing about `pair update`" measurement is marked superseded by this change.
- No `tech/` adoption file changes: this decides how our own CLI behaves, not what the project adopts.
