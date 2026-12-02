import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { syncFrontmatter } from '@pair/content-ops'
import {
  buildDatasetSkillNameMap,
  buildSkillLinkPathMap,
  applyKnownMirrorTransforms,
} from '../tools/skills-guide-mirror'
import { MIRROR_REGENERATE_COMMAND } from '../tools/skill-md-mirror'
import { sectionBetween } from './test-utils'

// Conformance guard for story #419: /publish-pr realigns the generated mirrors from
// the LOCAL dataset, at the last point where the regenerated output can still enter
// the branch — and commits it as its OWN commit, or says nothing at all.
//
// The behaviour of the command itself (regenerates, idempotent, fails loud, leaves
// authored changes alone) is exercised against a real fixture repo by
// `packages/dev-tools/src/quality-gates/contracts/regenerate-mirrors.test.ts`. What is guarded
// HERE is the part that lives in prose and can only regress in prose: which phase the
// step runs in, that the command is read from the adoption rather than named in the
// skill, that a no-op stays silent, and that the commit is separate and stages only
// generated paths.
//
// See ADL 2026-09-01-publish-pr-realigns-mirrors-before-the-gate.md.

const DATASET = join(__dirname, '../../dataset/.skills/capability/publish-pr/SKILL.md')
const MIRROR = join(__dirname, '../../../../.claude/skills/pair-capability-publish-pr/SKILL.md')
const SKILLS_DIR = join(__dirname, '../../dataset/.skills')
const WAY_OF_WORKING = join(__dirname, '../../../../.pair/adoption/tech/way-of-working.md')
const ROOT_PACKAGE_JSON = join(__dirname, '../../../../package.json')

const dataset = (): string => readFileSync(DATASET, 'utf-8')
const mirror = (): string => readFileSync(MIRROR, 'utf-8')

/** Phase 1's body, bounded by the next phase heading — fails closed on a rename. */
const phase1 = (): string =>
  sectionBetween(dataset(), '### Phase 1:', '### Phase 2: Resolve Merge Strategy')

/**
 * The `## Notes` section. It is the file's LAST section, so it runs to EOF and
 * `sectionBetween` (which needs an end marker) does not apply — this fails closed the
 * same way, by throwing when the heading is gone.
 */
const notes = (): string => {
  const content = dataset()
  const start = content.indexOf('## Notes')
  if (start === -1) throw new Error('publish-pr SKILL.md: `## Notes` heading not found')
  return content.slice(start)
}

describe('publish-pr realigns mirrors before its gate (#419)', () => {
  it('runs the realignment inside Phase 1, ahead of the /verify-quality composition', () => {
    const p1 = phase1()
    // Ordering is the whole point: mirror drift is what turns the gate red, and a red
    // gate HALTs — so a realignment placed after it is unreachable in the only case it
    // exists for. Anchored to the Phase 1 SPAN, not to the file: `/verify-quality`
    // appears in the frontmatter description and the composed-skills table long before
    // any phase, so a global indexOf comparison would pass on any arrangement.
    const realignIdx = p1.search(/pre-publish/)
    const gateIdx = p1.search(/ompose `\/verify-quality`/)
    expect(realignIdx).toBeGreaterThanOrEqual(0)
    expect(gateIdx).toBeGreaterThan(realignIdx)
  })

  it('reads the command from the adoption instead of naming one (portability)', () => {
    const c = dataset()
    expect(c).not.toContain('`mirror-realign-command`')
    expect(c).toContain('## Quality Gates')
    // A skill shipped to every adopter must not hardcode this repository's own script.
    expect(c).not.toContain('pnpm mirrors:regenerate')
  })

  it('skips the step entirely when no command is declared, reporting nothing', () => {
    const c = dataset()
    expect(c).toMatch(/Absent ⇒ the hook steps are skipped entirely/)
    expect(c).toMatch(/No `## Publish-PR Hooks` declared[\s\S]{0,200}skip the hook steps/)
  })

  it('regenerates from the LOCAL dataset, never from a published release', () => {
    const p1 = phase1()
    expect(p1).toMatch(/\*\*local\*\* dataset/)
    expect(p1).toContain('never a published release')
  })

  it('commits the generated paths ALONE, and never stages the whole tree', () => {
    const p1 = phase1()
    // Only the negated form is asserted: a bare `toContain('git add -A')` is satisfied by
    // the exact prose this test exists to forbid ("stage everything with `git add -A`"),
    // so it cannot distinguish the rule from its inverse. The regex below proves both.
    expect(p1).toMatch(/never `git add -A`/)
    expect(p1).toMatch(/stage \*\*only\*\* the paths that comparison produced/)
    expect(p1).toMatch(/never mixed into a feature commit/)
  })

  it('derives the staged set from a BEFORE/AFTER porcelain comparison, never from a path glob', () => {
    // The rule this replaces staged "the generated paths the command owns", resolved
    // through the adoption's owned-path globs. In this repository those globs include
    // root `.pair/**`, which holds 117 tracked AUTHORED files under `.pair/adoption/**`
    // (`git ls-files .pair/adoption | wc -l` -> 117). A contributor who edits
    // `.pair/adoption/tech/way-of-working.md`, leaves it unstaged and runs the skill
    // would have their prose committed under `chore: regenerate mirrors from local
    // dataset` — a commit they never wrote — contradicting this same phase's
    // "unstaged authored changes ... must survive the run untouched".
    const p1 = phase1()
    expect(p1).toMatch(
      /\*\*before\*\* snapshot — `git status --porcelain -z --untracked-files=all`/,
    )
    expect(p1).toMatch(
      /\*\*after\*\* snapshot \(`git status --porcelain -z --untracked-files=all` again/,
    )
    expect(p1).toMatch(/appeared, disappeared or changed between the two reads/)
    expect(p1).toMatch(/rather than from a \*\*path glob\*\*/)
    expect(p1).toMatch(/and never a glob/)
    // The portability payoff, stated where the rule is: no adopter enumerates globs.
    expect(p1).toMatch(/no adopter has to enumerate owned globs anywhere/)
  })

  it('pairs the porcelain snapshots with a content DIGEST of the already-dirty paths', () => {
    // Round-2 finding. A porcelain entry encodes STATUS, not content, so on a path that was
    // already dirty before the run the entry is identical either way. Concrete loss: HEAD
    // carries a drifted mirror, the contributor holds an uncommitted hand-edit to that same
    // file, the command regenerates it -> ` M <path>` before, ` M <path>` after. Under a
    // status-only comparison the agent reads NO CHANGE: no commit, no `Mirrors:` row, silence
    // — while the hand-edit is gone from disk and the branch still pushes the stale mirror,
    // turning `skills:conformance` red on the very PR this step exists to keep green.
    // MEASURED against the real script:
    // packages/dev-tools/src/quality-gates/contracts/regenerate-mirrors.test.ts, 'overwrites a pre-dirty
    // mirror while `git status --porcelain` stays byte-identical'.
    const p1 = phase1()
    expect(p1).toMatch(/content digest of every entry whose worktree file still exists/)
    expect(p1).toMatch(/`git hash-object -w <path>`/)
    expect(p1).toMatch(/encodes \*\*status, not content\*\*/)
    // The digest half must be IN the staged set, not merely detected.
    expect(p1).toMatch(/plus every path already dirty in the before snapshot whose digest changed/)
    // ...and the loss must be reported: silence is the failure mode, not the commit.
    expect(p1).toMatch(/overwrote uncommitted changes in: <path>/)
    expect(p1).toMatch(/Never silent here/)
    expect(dataset()).toMatch(/overwrote uncommitted changes in: <path> \(recover: /)
    // The no-op branch must require BOTH halves to be quiet, or it re-opens the same hole.
    expect(p1).toMatch(/equal \*\*and no dirty path's digest moved\*\*/)
  })

  it('scopes the digest to the porcelain shapes `git hash-object` can actually read', () => {
    // Round-3 finding (a). The digest pass, as first written, ran `git hash-object <path>` over
    // EVERY dirty entry. Two of the three ordinary shapes are not hashable, MEASURED in a scratch
    // repo (`rm gone.md`; `mkdir newdir && echo a > newdir/a.md`; hand-edit `tracked.md`):
    //   ` D gone.md`      -> fatal: could not open 'gone.md' for reading (exit 128)
    //   `?? newdir/`      -> fatal: Unable to hash newdir/            (exit 128)
    //   ` M tracked.md`   -> 6d9435b…
    // A fatal inside step 3 meets the step's own "non-zero exit → HALT" and blocks the PR on a
    // condition the snapshot pass itself created; and `?? dir/` is ONE entry however many files
    // under it the run rewrote — identical before and after, unhashable, so the untracked subtree
    // keeps exactly the status-vs-content blindness the digest was added to close.
    // Executed end to end against the real script:
    // packages/dev-tools/src/quality-gates/contracts/regenerate-mirrors.test.ts, 'the documented before/after
    // recipe survives every ordinary porcelain shape'.
    const p1 = phase1()
    expect(p1).toMatch(/`git status --porcelain -z --untracked-files=all`/)
    expect(p1).toMatch(/collapses a not-yet-committed directory into one `\?\? dir\/` entry/)
    expect(p1).toMatch(/fatal: Unable to hash dir\//)
    expect(p1).toMatch(/fatal: could not open 'gone\.md' for reading/)
    expect(p1).toMatch(/Skip those entries/)
    // Skipping deletions must be justified, not merely permitted: status DOES move on a recreated
    // path, so the digest is only needed where it cannot.
    expect(p1).toMatch(/moves its porcelain entry/)
    // The `git diff` escape hatch the earlier wording offered cannot cover the untracked half.
    expect(p1).toMatch(/it never reports untracked paths at all/)
    // Verify must not demand a digest from a path that has none.
    expect(p1).toMatch(
      /every pre-existing dirty path that is NOT in the set and still has a file on disk/,
    )
  })

  it('persists the before digest with `-w`, so the overwritten bytes are recoverable', () => {
    // Round-3 finding (b). Plain `git hash-object` hashes and throws the content away. After the
    // command overwrites a pre-dirty path the contributor's uncommitted bytes are in no HEAD (never
    // committed), no index, no disk (overwritten) and no ODB — so `overwrote uncommitted changes
    // in: <path>` named a loss with no remedy. MEASURED: `SHA=$(git hash-object -w tracked.md)`,
    // overwrite, `git cat-file -p $SHA` -> `v2-handedit`; the same sha taken WITHOUT `-w` ->
    // `fatal: Not a valid object name`.
    const p1 = phase1()
    expect(p1).toMatch(/writes the blob into the object database/)
    expect(p1).toMatch(/`git cat-file -p <sha>`/)
    expect(p1).toMatch(/overwrote uncommitted changes in: <path> \(recover: git cat-file -p <sha>/)
    // The after pass must NOT be told to write blobs: only the pre-overwrite content is at risk.
    expect(p1).toMatch(/re-hashing needs no `-w`/)
  })

  it('reads the porcelain NUL-separated, so a path git would quote is still a path', () => {
    // Round-4 finding (a). Porcelain v1 QUOTES and octal-escapes any path holding a space or a
    // non-ASCII byte, so the path field taken from the entry is not a filename and the
    // "worktree file still exists" test drops it from the digest. MEASURED in a scratch repo:
    // `git status --porcelain -uall` over `with space.md` / `caffè.md` prints
    // ` M "with space.md"` and ` M "caff\303\250.md"`, and both resolve to no such file.
    // CONCRETE LOSS: a generated `docs/My Guide.md`, already dirty with a hand-edit, is
    // overwritten by the run — entry unchanged before and after, digest never taken, so the
    // comparison reads NO CHANGE: the hand-edit dies with no `recover:` row AND the
    // regenerated bytes are never staged, so the branch pushes the stale mirror. Second shape:
    // a NEW generated file with a space appears only in the after snapshot and the agent
    // stages the literal quoted string — `git add '"con spazio.md"'` -> `fatal: pathspec ...
    // did not match any files`, mid-step. Executed against the real script:
    // packages/dev-tools/src/quality-gates/contracts/regenerate-mirrors.test.ts, 'the snapshot recipe
    // sees a path with a space and a non-ASCII byte — the default parse does not'.
    const p1 = phase1()
    expect(p1).toMatch(/\*\*`-z`\*\*/)
    expect(p1).toMatch(/quotes and octal-escapes/)
    expect(p1).toMatch(/NUL-separated/)
    // -z also fixes the rename shape, and the price of that is one parsing rule that must
    // be stated: the old path is a SECOND field, not an entry.
    expect(p1).toMatch(/`R {2}<new>` \+ a second field holding `<old>`/)
    expect(p1).toMatch(/split on NUL/)
  })

  it('commits by PATHSPEC, so content staged before the run is never swept in', () => {
    // Round-4 finding (b). The staging rule protects UNSTAGED authored work, but a plain
    // `git commit` after `git add <paths>` commits the WHOLE INDEX. MEASURED: with
    // `M  authored.md` (staged prose) and ` M mirror.md` (regenerated),
    // `git add mirror.md && git commit -m 'chore: regenerate mirrors from local dataset'`
    // produces a commit listing BOTH — the contributor's prose under a regeneration message,
    // in a commit they never wrote. Reachable on the ordinary path: publish-pr is standalone,
    // explicitly runs on a dirty tree, and a resumed/interrupted implement leaves a populated
    // index. `git commit -m … -- <paths>` commits only the pathspec and leaves `M  authored.md`
    // staged and untouched. Executed against the real script (both forms, same fixture):
    // regenerate-mirrors.test.ts, 'the regeneration commit carries only the regenerated paths,
    // never a pre-STAGED authored file'.
    const p1 = phase1()
    expect(p1).toMatch(/git commit -m "chore: regenerate mirrors from local dataset" -- <paths>/)
    expect(p1).toMatch(/already staged before the run/)
    expect(p1).toMatch(/never part of this commit/)
  })

  it('stages first, because a pathspec cannot name a mirror the run just CREATED', () => {
    // The residual of the round-4 pathspec fix, and its paired failure path. `git commit --
    // <paths>` resolves the pathspec against paths git ALREADY KNOWS (index or HEAD), so the
    // single most common shape this step produces — a contributor adds a file to the dataset,
    // the run CREATES its mirror, `?? <path>` — is not committable by pathspec alone.
    // MEASURED in a scratch repo (untracked `brandnew.md`):
    //   git commit -m 'chore: regenerate mirrors from local dataset' -- brandnew.md
    //   -> error: pathspec 'brandnew.md' did not match any file(s) known to git   (exit 1)
    // and the whole commit aborts, so the regenerated mirror never lands: the branch pushes
    // without it and its own `skills:conformance` job goes red — the exact failure the
    // realignment step exists to prevent, now caused by the step. The reason the omission is
    // SILENT is the other half of the table, measured on the same tree: ` M tracked.md` and
    // ` D gone.md` DO commit by pathspec while unstaged (`git show --name-status` -> `M
    // tracked.md`, `D gone.md`), so a recipe without `git add` works on every drifted or
    // removed mirror and fails only on the first NEW one. Executed against the real script:
    // packages/dev-tools/src/quality-gates/contracts/regenerate-mirrors.test.ts, 'stages a newly created
    // mirror before committing it — a pathspec alone cannot name it'.
    const p1 = phase1()
    expect(p1).toMatch(/`git add <paths>`, then `git commit -m/)
    expect(p1).toMatch(
      /replaces the index as the commit's \*\*scope\*\*, not the `git add` as its \*\*step\*\*/,
    )
    expect(p1).toMatch(/did not match any file\(s\) known to git/)
    // The asymmetry must be stated, or the next editor drops the `git add` again for the same
    // reason it was dropped once: on every case they are likely to try, it is redundant.
    expect(p1).toMatch(/modified or deleted \*\*does\*\* commit by pathspec while unstaged/)
  })

  it('leaves what the run REMOVED out of the stageable set, and names it with its recover sha', () => {
    // Round-6 finding (Major). A `behavior: "mirror"` registry (apps/pair-cli/config.json —
    // `knowledge`, `github`, `agents`) makes the target EQUAL to the dataset, so a file only the
    // target has is deleted: a contributor's untracked `.pair/knowledge/wip-draft.md` is gone after
    // the run, and its `??` entry has DISAPPEARED — which puts it in the step-4 set. MEASURED with
    // the real script: `git add .pair/knowledge/wip-draft.md` -> `fatal: pathspec ... did not match
    // any files`, exit 128; the staged-new shape (`A ` -> `AD`) passes `git add` (staging the
    // removal) and then fails the pathspec commit, exit 1, aborting every genuine regeneration in
    // the same set. Phase 1 dies AFTER the destructive run, and the draft is destroyed with no
    // report row: `overwrote uncommitted changes in:` fires only on a digest that MOVED, never on an
    // entry that vanished — though the `-w` blob exists and `git cat-file -p <sha>` prints it back.
    // Executed end to end: regenerate-mirrors.test.ts, 'deletes an uncommitted file under a mirror
    // registry — nothing to stage, only the `-w` blob survives'.
    const p1 = phase1()
    expect(p1).toMatch(/removed untracked: <path> \(recover: git cat-file -p <sha> > <path>\)/)
    expect(p1).toMatch(/fatal: pathspec '<path>' did not match any files/)
    // Both shapes HEAD does not know must be named, or the staged-new one re-opens the hole.
    expect(p1).toMatch(/`\?\?` or `A\.`/)
    // The exclusion has to reach the pathspec too, not only the `git add`.
    expect(p1).toMatch(/neither in `git add <paths>` nor in the pathspec/)
    // ...and the row is on the report, next to the overwrite row.
    expect(dataset()).toMatch(
      /removed untracked: <path> \(recover: git cat-file -p <blob-sha> > <path>\)/,
    )
  })

  it('treats a staged set whose cached diff is empty as a no-op, never as a failed commit', () => {
    // Round-6 finding (Minor). A path whose dataset render EQUALS HEAD moves its entry when the run
    // rewrites it (`M ` -> `MM`; `D ` -> `D ` + `??`; ` M` -> gone), so it is in the set — but after
    // `git add` the index equals HEAD for it. MEASURED with the real script over all three shapes
    // at once: `git diff --cached --quiet -- a b c` exits 0 and `git commit -m … -- a b c` is
    // `nothing to commit, working tree clean`, exit 1 — a recipe with no branch for that aborts
    // Phase 1, and the two hand-edits are gone from disk AND index with no report row, because
    // they entered the set through the ENTRY comparison, not through a digest moving on an
    // unchanged entry. The recover row therefore has to be driven by the digest comparison alone,
    // independent of how the path entered the set. Executed end to end: regenerate-mirrors.test.ts,
    // 'a non-empty set whose cached diff is empty is a no-op, never a failed commit'.
    const p1 = phase1()
    expect(p1).toMatch(/`git diff --cached --quiet -- <paths>`/)
    expect(p1).toMatch(/nothing to commit, working tree clean/)
    // Empty ⇒ the no-op branch (silent), but the recover row is emitted regardless of the commit.
    expect(p1).toMatch(/whether or not a commit was made/)
    // A mixed set commits a SUBSET, so the Verify compares against the cached list, not the set.
    expect(p1).toMatch(/`git diff --cached --name-only -- <paths>`/)
    expect(p1).not.toMatch(/its file list equals that set exactly/)
  })

  it('HALTs before the run over untracked files under the UNSAFE trees — not every tree the command writes into', () => {
    // Round-6 finding (Minor). The `adoption` registry is `behavior: "add"` — a file only the
    // target has survives — and the CLI's `generateLlmsTxt` indexes the WHOLE `.pair/adoption/**`
    // tree it finds on disk, untracked files included. MEASURED with the real script: untracked
    // `.pair/adoption/tech/wip-note.md` -> `.pair/llms.txt` gains
    // `- [adoption note](.pair/adoption/tech/wip-note.md)`; under the staging rule the index is
    // committed (entry appeared) and the note is not (entry unchanged) — a dangling link, and the
    // contributor's private WIP filename in history. Bytes untouched, derived output leaked. The
    // same untracked file under a MIRROR registry is deleted instead. Both are avoided by the same
    // precondition, checked BEFORE the command runs, when a HALT still costs nothing. Executed end
    // to end, remedy included: regenerate-mirrors.test.ts, 'indexes an untracked adoption file into
    // the generated llms.txt — stash it before the run'.
    //
    // Round-7 finding (Minor): round 6 scoped that check to "the trees the command writes into",
    // and the command ALSO writes into trees whose behaviour neither deletes nor indexes a foreign
    // file (`.claude/**` is `overwrite`; `.github/{workflows,ISSUE_TEMPLATE,...}` is `skip`).
    // MEASURED: untracked `.claude/settings.local.json` and `.github/workflows/wip.yml` survive
    // the run byte-identical, entry-identical and unindexed — so the round-6 scope HALTed every
    // publish for a loss that does not happen. The scope is now the UNSAFE set the adoption names
    // (deleted or indexed), and the skill says in so many words that a written tree is not enough.
    // Every row: regenerate-mirrors.test.ts, 'leaves an untracked file under an overwrite or skip
    // tree byte-identical and unindexed'.
    const c = dataset()
    const p1 = phase1()
    expect(p1).toMatch(/generated index such as `llms\.txt`/)
    expect(p1).toMatch(/`git stash push -u -- <paths>`/)
    expect(p1).toMatch(/`git stash pop`/)
    // The check is scoped by the UNSAFE trees the adoption names, and skipped when it names none.
    expect(c).toMatch(/the unsafe trees the adoption names/)
    expect(c).toMatch(/names no unsafe trees[\s\S]{0,300}skipped/)
    // ...and the skill itself rules the written-but-harmless trees OUT of that set, by behaviour.
    expect(c).not.toMatch(/under the trees the command writes into/)
    expect(p1).toMatch(/`overwrite` or `skip`[\s\S]{0,400}byte-identical/)
    expect(p1).toMatch(/not (in|part of) (that|the) set/)
    // A HALT condition, listed with the others.
    expect(c).toMatch(/\*\*Untracked files under the unsafe trees\*\* \(Phase 1\)/)
  })

  it('names the commit a regeneration, never a fix (an overwritten hand-edit was restored)', () => {
    const p1 = phase1()
    expect(p1).toMatch(/regenerate mirrors from local dataset/)
    expect(p1).toMatch(/never a "fix"/)
  })

  it('verifies survival by CONTENT, so the check cannot certify an unseen overwrite', () => {
    const p1 = phase1()
    expect(p1).toMatch(/unstaged authored changes[\s\S]{0,200}must survive the run untouched/)
    // The previous wording — "`git status` still shows every pre-existing unstaged authored
    // change, untouched" — PASSES on an overwritten file: the path is still listed, because
    // that is what an overwrite of a dirty path leaves behind. The Verify must read the
    // digest, and must say why the listing is not evidence.
    expect(p1).not.toMatch(/`git status` still shows every pre-existing unstaged authored change/)
    expect(p1).toMatch(
      /every pre-existing dirty path that is NOT in the set and still has a file on disk still carries its before digest/,
    )
    expect(p1).toMatch(/certify the loss it is meant to catch/)
  })

  it('stays SILENT on a no-op — no commit and no output row', () => {
    const p1 = phase1()
    expect(p1).toMatch(/a no-op stays \*\*silent\*\*/)
    expect(p1).toMatch(/no commit, and no output row/)
    // The Mirrors row is conditional, which is what "reports nothing" means in a
    // fixed-shape report: the row is absent, not filled with "nothing to do".
    expect(dataset()).toMatch(/omit this row entirely when nothing was committed/)
  })

  it('commits drift in a file the branch never touched, and says so', () => {
    expect(phase1()).toMatch(/Drift in a file this branch never touched is committed here too/)
  })

  it('HALTs before any PR side effect when the command exits non-zero', () => {
    const c = dataset()
    expect(phase1()).toMatch(/non-zero exit → HALT\*\* before any PR side effect/)
    expect(c).toMatch(/exits non-zero\*\* \(Phase 1\)[\s\S]{0,200}no PR side effects/)
  })

  it('Notes carve the Phase-1 write out instead of denying it', () => {
    // A skill whose behaviour IS its prose cannot carry a normative "does not modify
    // source files" in Notes while Phase 1 writes and commits files: an agent or
    // maintainer reconciling the two can conclude the realignment is out of contract
    // and skip or delete it. The Notes bullet must name the exception.
    const n = notes()
    expect(n).not.toMatch(/it does not modify source files/)
    expect(n).toMatch(
      /modifies files \*\*only\*\* through the adoption-declared hooks \(Phase 1 `pre-publish`\)/,
    )
    expect(n).toMatch(/never renders a review verdict, and never merges/)
  })

  it('installed mirror is reproducible from the dataset via the real transform', () => {
    // Same whole-file guarantee implement-compose-close.test.ts asserts: the mirror must
    // equal the dataset run through the `pair update` copy pipeline (frontmatter `name`
    // rename + the `/command` and `.skills/**` link rewrites). A hand-ported mirror —
    // the exact anomaly #419's command exists to make unnecessary — fails here.
    const reconstructed = applyKnownMirrorTransforms(
      syncFrontmatter(dataset(), { from: 'publish-pr', to: 'pair-capability-publish-pr' }),
      buildDatasetSkillNameMap(SKILLS_DIR),
      buildSkillLinkPathMap(SKILLS_DIR),
    )
    expect(mirror()).toBe(reconstructed)
  })
})

describe("this repository's own wiring for the realignment (#419)", () => {
  it('declares mirror-realign-command, so the step actually runs here', () => {
    const wow = readFileSync(WAY_OF_WORKING, 'utf-8')
    expect(wow).toMatch(/\*\*`mirror-realign-command`\*\*: `pnpm mirrors:regenerate`/)
  })

  it('names the UNSAFE trees explicitly — deleted under mirror, indexed under add — and rules the overwrite/skip trees out', () => {
    // Round-6 finding (Minor): the bullet lists where the output lands but not that the writer
    // reads the WHOLE target tree — so an untracked adoption file is indexed into `.pair/llms.txt`,
    // and an untracked knowledge file is deleted. Round-7 finding (Minor): the HALT was scoped to
    // that "where the output lands" list, which also holds `.claude/**` (overwrite) and
    // `.github/workflows/**` (skip) — trees the run leaves a foreign file byte-identical and
    // unindexed under. The bullet now names the unsafe set and the safe set separately; every
    // row is measured in regenerate-mirrors.test.ts against the real script and the real
    // registry config (apps/pair-cli/config.json + llms-generation.ts).
    const wow = readFileSync(WAY_OF_WORKING, 'utf-8')
    const gates = sectionBetween(wow, '## Quality Gates', '### Review Tier Matrix')
    expect(gates).toMatch(/untracked[\s\S]{0,400}`\.pair\/llms\.txt`/)
    expect(gates).toMatch(/behavior: "mirror"/)
    expect(gates).toMatch(/behavior: "add"/)
    expect(gates).toMatch(/git stash push -u/)
    // The unsafe set, by tree and by fate.
    const unsafe = /\*\*Unsafe[^*]*\*\*([\s\S]*?)\*\*Safe/.exec(gates)
    expect(unsafe).not.toBeNull()
    const unsafeText = unsafe?.[1] ?? ''
    expect(unsafeText).toContain('`.pair/knowledge/**`')
    expect(unsafeText).toContain('`.github/agents/**`')
    expect(unsafeText).toMatch(/\*\*deleted\*\*/)
    expect(unsafeText).toContain('`.pair/adoption/product/**`')
    expect(unsafeText).toContain('`.pair/adoption/tech/**`')
    expect(unsafeText).toContain('`.pair/adoption/decision-log/**`')
    expect(unsafeText).toMatch(/\*\*survives but is indexed\*\*/)
    expect(unsafeText).not.toContain('`.claude/**`')
    // The safe set: written into, harmless — named so the HALT cannot be read onto them again.
    const safe = /\*\*Safe[^*]*\*\*([\s\S]*?)`git stash push -u/.exec(gates)
    expect(safe).not.toBeNull()
    const safeText = safe?.[1] ?? ''
    expect(safeText).toContain('`.claude/**`')
    expect(safeText).toContain('`.claude/settings.local.json`')
    expect(safeText).toContain('`.github/workflows/**`')
    expect(safeText).toContain('`.github/ISSUE_TEMPLATE/**`')
    expect(safeText).toMatch(/behavior: "overwrite"/)
    expect(safeText).toMatch(/`skip`/)
  })

  it('declares it under Quality Gates — the section publish-pr reads', () => {
    const wow = readFileSync(WAY_OF_WORKING, 'utf-8')
    const gates = sectionBetween(wow, '## Quality Gates', '### Review Tier Matrix')
    expect(gates).toContain('`mirror-realign-command`')
  })

  it('every mirror guard prints a command the root package.json actually defines', () => {
    // MIRROR_REGENERATE_COMMAND is the copy of the script name that had NO guard tying
    // it to package.json. `gate:composition` covers dev-tools' MIRROR_REMEDY_SCRIPT and
    // the test above covers the way-of-working literal, so renaming the script to
    // `mirrors:sync` in package.json + MIRROR_REMEDY_SCRIPT + way-of-working.md left
    // both green while every mirror-guard failure still printed
    // "Regenerate with 'pnpm mirrors:regenerate'" — a dead command, the exact class
    // gate:composition exists to prevent for the other remedy step. This closes it from
    // this side: the two packages now both fail against the same package.json.
    const rootPkg = JSON.parse(readFileSync(ROOT_PACKAGE_JSON, 'utf-8')) as {
      scripts?: Record<string, string>
    }
    const runner = 'pnpm '
    expect(MIRROR_REGENERATE_COMMAND.startsWith(runner)).toBe(true)
    const script = MIRROR_REGENERATE_COMMAND.slice(runner.length)
    expect(Object.keys(rootPkg.scripts ?? {})).toContain(script)
  })
})
