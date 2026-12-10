# Decision: `/pair-capability-publish-pr` realigns the mirrors BEFORE its gate, through an adoption-declared command

## Date

2026-09-01

## Status

Active

## Category

Process Decision

## Context

Story #419 replaces `pair update` with a dedicated, local, deterministic realignment command
(`pnpm mirrors:regenerate`) as the remedy every mirror-equality guard names, written where a
commit is still possible: pull-request creation. Four things to decide before writing the step
into `/pair-capability-publish-pr`.

**1. Phase order.** The card proposed Phase 2 ("Resolve Merge Strategy & Prepare Base"), after
Phase 1's quality gate. Mirror drift is what turns Phase 1 red, and a red Phase 1 **HALTs** the
skill, so the remedy would be unreachable in the only case it exists for. Also, a gate run
before regeneration judges a tree the PR no longer contains.

**2. Naming the command.** `/pair-capability-publish-pr` ships to every project installing the
pair corpus; `pnpm mirrors:regenerate` is a script of *this* repository. Hardcoding it emits a
step no adopter can run, on a repo with no mirrors.

**3. What to stage.** Staging "the generated paths the command owns" via owned-path globs is
unsound: root `.pair/**` is on that list and holds 117 tracked *authored* files under
`.pair/adoption/**` (`git ls-files .pair/adoption | wc -l` → 117). A contributor with an
unstaged edit to `.pair/adoption/tech/way-of-working.md` would have their prose committed under
`chore: regenerate mirrors from local dataset`, contradicting "unstaged authored changes must
survive the run untouched".

**4. Where a script's own behaviour is tested.** ADL
[2026-07-13-gate-tooling-code-in-tested-modules.md](./2026-07-13-gate-tooling-code-in-tested-modules.md)
forbids black-box `spawnSync`/`exec` of a script inside a vitest unit test and routes CLI-level
verification to `scripts/smoke-tests/`. `scripts/regenerate-mirrors.sh` is a *thin wrapper whose
behaviour is the entire deliverable* (no module to extract; the story's constraint is "no new
generation logic"). `run-format.test.ts` already deviates the same way, unrecorded.

## Decision

**The realignment runs first inside Phase 1, ahead of `/pair-capability-verify-quality`, and the command it runs is
read from the adoption, never named in the skill.**

- Phase 1 is renamed **"Realign Generated Mirrors, then Quality Gate (BLOCKING)"**. The realignment
  is steps 1–4; the gate composition is step 5 onward, unchanged.
- The command comes from `way-of-working.md` → `## Quality Gates` → **`mirror-realign-command`**.
  **Absent ⇒ the whole step is skipped** — the zero-configuration default, not a degradation: a
  project with no generated mirrors must not be told to run a script it does not have.
- The step commits **only** the generated paths, as **its own commit**, and only when the command
  produced a diff. A true no-op is **silent**: no commit, no output row. The `Mirrors:` row is
  emitted when a commit was made OR when uncommitted work was overwritten or removed (the recover
  rows below never wait for a commit); otherwise omitted.
- **The staged set is the command's own effect, not a path glob.** The skill snapshots
  `git status --porcelain -z` before running the command and again after, and stages exactly the
  paths whose entry appeared, disappeared or changed. A glob is wrong wherever generated output and
  authored files share a prefix; the comparison cannot be, because an untouched file has an
  identical entry in both snapshots. Corollary: **no adopter enumerates owned globs anywhere**;
  this file's own list of written trees is descriptive only.
- **The comparison is content-aware on paths ALREADY dirty**, because a porcelain entry encodes
  status, not content. The before snapshot carries a digest (`git hash-object -w`) of every dirty
  path **whose worktree file exists**, read from `git status --porcelain -z --untracked-files=all`;
  the staged set is the entries that appeared/disappeared/changed **plus the pre-dirty paths whose
  digest moved**. Without it: HEAD carries a drifted mirror, the contributor holds an uncommitted
  edit to it, the command regenerates it — the same unstaged-modified entry on both reads — a
  status-only comparison reads NO CHANGE, the hand-edit is destroyed unreported *and* the stale
  mirror is pushed. Test: `regenerate-mirrors.test.ts` ("overwrites a pre-dirty mirror while
  `git status --porcelain` stays byte-identical").
- **The snapshot is read NUL-separated (`-z`)**: porcelain v1 quotes and octal-escapes any path
  with a space or non-ASCII byte (` M "with space.md" `), so the path read off it is not a
  filename, fails the file-exists test and drops out of the digest silently (hand-edit overwritten,
  no `recover:` row, stale mirror pushed); and a new generated file with a space makes
  `git add '"with space.md"'` fail as a pathspec. `-z` prints raw bytes, so the snapshot is
  **split on NUL** (a filename may contain a newline) and a rename entry's `<old>` arrives as a
  second field to be consumed, not read as an entry. Test: `regenerate-mirrors.test.ts` ("the
  snapshot recipe sees a path with a space and a non-ASCII byte — the default parse does not").
- **The regeneration commit is made by PATHSPEC, never by a bare `git commit`.** `git add <paths>`
  then a plain `git commit` commits the whole INDEX: with `M  authored.md` staged and ` M mirror.md `
  regenerated, the commit lists both, the contributor's prose under
  `chore: regenerate mirrors from local dataset`. This is ordinary (the skill is standalone, runs
  on a dirty tree; an interrupted `/pair-process-implement` leaves a populated index), and the
  step-4 Verify catches it only after the commit exists, and a Verify failure is not a HALT. So:
  `git commit -m "…" -- <paths>` commits only the pathspec and leaves staged entries untouched.
  The pathspec replaces the index as the commit's **scope**, not `git add` as its **step**: a
  pathspec resolves against paths git already knows, so a mirror the run CREATED (`?? <path>`,
  e.g. a file added to the dataset) is `error: pathspec '<path>' did not match any file(s) known
  to git`, exit 1, aborting the whole commit. A modified or deleted tracked path commits by
  pathspec while unstaged, so a dropped `git add` looks harmless until the first new mirror; the
  recipe states both step and asymmetry. Test: `regenerate-mirrors.test.ts` ("stages a newly
  created mirror before committing it — a pathspec alone cannot name it").
- **Each of the three remaining snapshot-recipe rules is load-bearing**: `--untracked-files=all`,
  because the default reports an uncommitted directory as one `?? dir/` entry, identical on both
  reads whatever the run wrote inside, and `git hash-object dir/` is `fatal: Unable to hash dir/`;
  **file-exists scoping**, because `git hash-object` on a ` D ` entry is
  `fatal: could not open … for reading` (exit 128) and the non-zero → HALT would block the PR on
  a condition the snapshot pass created (safe to skip: a recreated deletion *moves* its entry);
  and **`-w`**, because plain `git hash-object` discards the bytes it hashes.
- **The overwrite is reported *and* recoverable, never silent.** Those paths are committed like
  any other write (the regenerated content must ship), and each is named on the `Mirrors:` row —
  `overwrote uncommitted changes in: <path> (recover: git cat-file -p <sha> > <path>)`. The
  `-w` blob plus that line is the remedy, not the commit. And the step-4 Verify reads the
  **digest** of every pre-existing dirty path not in the staged set **that still has a file on
  disk**, not `git status`'s listing, which an overwrite also leaves behind.
- **A thin script whose behaviour IS the deliverable may be exercised from vitest**, black-box,
  against a throwaway fixture — a bounded, documented exception to ADL 2026-07-13, which otherwise
  stands unchanged. Conditions, all of them: the script holds no logic that could be extracted to a
  module (extract it instead, per that ADL); the fixture is disposable and never the real repo; the
  test asserts observable behaviour (exit status, stderr reason, files on disk), never the script's
  source text. The smoke suite is not the home: `scripts/smoke-tests/` exercises the *published*
  CLI end to end, and these cases point `TOOLCHAIN_ROOT` at a broken tree (no turbo, a failing
  build, a build that writes no `dist/cli.js`), which a smoke scenario over a working installation
  cannot produce. Applies to `packages/dev-tools/src/quality-gates/regenerate-mirrors.test.ts` and,
  retroactively, `run-format.test.ts`.
- **What the run REMOVED leaves the stageable set and is named.** A `behavior: "mirror"` registry
  deletes a contributor's untracked `.pair/knowledge/wip-draft.md`; its `??` entry disappears,
  putting it in the set, and `git add <path>` on it is `fatal: pathspec … did not match any
  files`, exit 128; the staged-new shape (porcelain `A.` → `AD`) passes `git add` and fails the
  pathspec commit, exit 1, aborting every genuine regeneration in the set. Such paths go neither
  in `git add` nor in the pathspec and are named `removed untracked: <path> (recover: git cat-file
  -p <sha> > <path>)` from the before `-w` digest (the overwrite row fires on a moved digest, not
  a vanished entry).
- **A staged set whose cached diff is empty is a no-op, not a failed commit.** A path whose render
  already equals HEAD moves its entry when rewritten (`M.` → `MM`, `D.` → `D.` + `??`, `.M` →
  gone) yet equals HEAD in the index after `git add`; `git commit … -- <paths>` over only such
  paths is `nothing to commit, working tree clean`, exit 1. The recipe runs
  `git diff --cached --quiet -- <paths>` after staging: empty ⇒ no commit; the recover rows are
  driven by the digest comparison alone, commit or not (the two hand-edits are gone from disk
  *and* index, so a row waiting for the commit would never name them). The Verify compares the
  commit's file list to `git diff --cached --name-only`, since a mixed set commits a subset.
- **Untracked files under the unsafe trees HALT the step before the command runs.** The writer
  reads the whole target tree: under a mirror registry an untracked file is deleted; under the
  `add` registry (`.pair/adoption`) it survives but `generateLlmsTxt` indexes it, so the committed
  `.pair/llms.txt` carries a dangling link and the contributor's private WIP filename. The harm
  depends on *which* tree, and the skill owns no globs, so the check is scoped by the trees the
  adoption's `mirror-realign-command` entry names, HALTs on any `??`/`A.` entry under them with the
  remedy `git stash push -u -- <paths>` / `git stash pop`, and is skipped when the adoption names
  none. A HALT here costs nothing (nothing written yet, unlike the rejected post-run HALT).
  Postcondition: stashed, the run leaves `llms.txt` untouched; popped, the note is back.
- **The check scope is the UNSAFE trees, not the WRITTEN ones.** Harm exists only where the
  registry *behaviour* deletes or indexes a foreign file. The command also writes into trees whose
  behaviour does neither: `.claude/**` is `overwrite` (`skills`, `workflows`, `agent-definitions`),
  and every `.github/` folder outside `agents` is `skip` (the `github` registry is
  `include: ["/agents"]`; `operations.ts`: never removed, never descended into). Scoping to the
  written trees would HALT every publish for a contributor with an untracked
  `.claude/settings.local.json` or `.github/workflows/wip.yml` (both come out byte-identical and in
  no index), demanding a stash for a loss that does not happen. Full table, from the producer
  (`apps/pair-cli/config.json` + `llms-generation.ts`), asserted row by row against the real script
  (`regenerate-mirrors.test.ts`, 'leaves an untracked file under an overwrite or skip tree
  byte-identical and unindexed'): **deleted** `.pair/knowledge/**`, `.github/agents/**` (mirror;
  removed *before* the index is generated, so never indexed); **indexed**
  `.pair/adoption/{product,tech,decision-log}/**` `.md`/`.mdx` (add + the three `generateLlmsTxt`
  sections); **overwritten** an untracked `AGENTS.md` (one-file mirror registry rewrites, not
  deletes: the digest's `overwrote …` row, not the HALT; impossible here anyway, the file is
  tracked); **untouched** `.claude/**`, `.github/{workflows,ISSUE_TEMPLATE,…}/**`,
  `.github/skills/` (a symlink into `.claude/skills/`), `.pair/adoption/` outside the three
  sections or a non-`.md` inside them, the rest of `.pair/**`. The adoption bullet names the unsafe
  and safe sets separately; the skill's Adoption Inputs, step 3, HALT Conditions and Graceful
  Degradation read the unsafe set and say a written tree is not enough; the conformance guard pins
  both texts. `AGENTS.md` is overwritten, not deleted, so the digest row covers it and it is out
  of the HALT set; `.pair/knowledge/{how-to,guidelines}` are deleted before indexing, so the
  mirror row subsumes them.
- A non-zero exit from the command **HALTs** before any PR side effect — the same shape as the
  gate-red HALT it now precedes.
- This project declares `mirror-realign-command: pnpm mirrors:regenerate`.

## Alternatives Considered

- **Step in Phase 2, after the gate (the card's proposal)**: unreachable on drift, because Phase 1
  HALTs first; and it would leave the gate's verdict describing a tree the PR does not contain.
- **Hardcode `pnpm mirrors:regenerate` in the skill**: makes a repo-specific script part of a
  distributed corpus. Every adopter would get a step that fails or does nothing.
- **Let the gate apply the fix itself**: declined already, by ADL
  [2026-07-31-pre-push-gate-is-check-only.md](./2026-07-31-pre-push-gate-is-check-only.md) — the
  gate reports, it never writes. This decision keeps that rule intact: the writer is an explicit,
  separately-committed step, not a hook side effect.
- **Fold the realignment into `pnpm format`**: the other option that ADL left open, and declined
  with it — formatting must stay formatting, and must not reach outside format scope.
- **Stage by owned-path glob (the first draft)**: rejected — see Context 3. The glob covers authored
  files in this repo, and any adopter would have to enumerate its own, correctly, for a rule whose
  failure mode is committing someone else's work.
- **HALT when the run overwrote a pre-dirty path**: rejected. The overwrite has already happened by
  the time it is detectable — the command ran — so a HALT recovers nothing the contributor lost, and
  it additionally blocks the PR on a condition this step itself caused, leaving the drift in place.
  Committing the regenerated content and *naming the loss* keeps both the mirror and the contributor
  informed; only the silence was the defect.
- **Move the script tests to `scripts/smoke-tests/`**: rejected — see Context 4. The suite would lose
  the broken-toolchain cases outright (a smoke scenario runs against a working install), and vitest
  is where the assertions and the fixture helpers already live.
- **Extract `regenerate-mirrors.sh`'s logic into a module and unit-test that**: rejected — there is
  no logic to extract. The script's content is argument resolution and five fail-loud guards over
  the filesystem and a subprocess; a module wrapping them would be tested through the same
  filesystem fixtures, one indirection further from what actually runs.

## Consequences

- `/pair-capability-publish-pr` commits on the contributor's behalf. That is acceptable **only** under the
  constraints above: generated content, its own commit, named as a *regeneration* (never a "fix" —
  an overwritten hand-edit was restored, not repaired), never `git add -A`, and never a bare
  `git commit` — so both the unstaged authored changes in the working tree and anything the
  contributor had already staged survive untouched.
- Drift in a file the branch never touched is committed here too, and reported. Surprising, but
  pushing knowingly stale generated output is worse.
- Running `/pair-capability-publish-pr` twice commits nothing the second time — the command is idempotent.
- A project that adopts the key inherits the behaviour; one that does not sees no change at all.

## Adoption Impact

- `adoption/tech/way-of-working.md` → `## Quality Gates`: declare `mirror-realign-command`
  (`pnpm mirrors:regenerate`), state the absent-⇒-skipped default, mark the written-tree list as
  descriptive rather than a staging rule, state the writer/checker scope asymmetry (the guards
  check the dataset-sourced mirrors; the command additionally rewrites skill references across the
  whole installed tree, which nothing verifies), and state that the writer reads the whole target
  tree — untracked files are deleted under mirror registries and indexed into `.pair/llms.txt`
  under the `add` one, byte-identical and unindexed under `overwrite`/`skip` — naming the unsafe
  trees and the safe trees separately, so the run starts with none under the unsafe ones and
  `/pair-capability-publish-pr` HALTs on nothing else.
- `adoption/tech/way-of-working.md` → `## Quality Gates` → "Gate & tooling code": record the bounded
  vitest exception above next to the rule it qualifies, so the two are read together.
- [2026-07-13-gate-tooling-code-in-tested-modules.md](./2026-07-13-gate-tooling-code-in-tested-modules.md):
  unchanged in force; its "scripts are never unit-tested" clause gains a pointer to this record's
  bounded exception.
- `packages/knowledge-hub/dataset/.skills/capability/publish-pr/SKILL.md`: Phase 1 renamed and
  extended, `Adoption Inputs` gains the key, `Output Format` gains the conditional `Mirrors:` row,
  `HALT Conditions` gains the command-failed HALT, `Graceful Degradation` gains the absent-key skip.
  The generated `.claude/skills/pair-capability-publish-pr/**` mirror is regenerated, never
  hand-ported.
