# PM / Code-Host Adapter — Extension Guide

How to make the delivery cycle (`/pair-workflow-cycle`, `pair-cli run --card`, the batch engine's stages) talk to a PM tool or code host it does not support yet. Adding a host is **one new file** plus **one way-of-working declaration** — never an edit to an existing adapter, to `cycle-state.mjs`, or to any cycle rule.

## Where adapters live

Every workflow skill that runs a cycle script ships the same directory, byte-identical:

```text
.skills/workflow/<skill>/scripts/host/
├── index.mjs          registry, resolution (ADR-018), the once-per-coordinator binding
├── adapter-kit.mjs    defineAdapter, the shared card hash, the marker upsert, the CLI spawn
├── github.mjs         GitHub (gh)
├── azure-devops.mjs   Azure DevOps (az boards / az repos / az devops invoke)
├── filesystem.mjs     Filesystem backlog (PM side only — cards are the backlog's markdown files)
├── linear.mjs         Linear (PM side only — GraphQL through curl, key from LINEAR_API_KEY)
└── <id>.mjs           ← your adapter
```

**Registration is the file itself.** `index.mjs` exports `loadAdapters(dir)`, which loads every `<id>.mjs` in the directory whose default export is `defineAdapter({ id: '<id>', … })`; there is no list to edit. A file that fails to load is recorded as broken and can never be bound; the other adapters keep working. `resolveHosts({ text, registry })` is the pure function from way-of-working text to `{ pmTool, codeHost }`; `bindHosts({ dir, from, registry, transport })` turns a resolution (or a registry) into the `{ pm, code }` pair a caller uses.

Ship the file in **every** workflow skill's `scripts/host/` — `cycle`, `green-fix`, `implement-phase`, `red-spec`, `red-verify`, `review-phase` (the dataset copies under `packages/knowledge-hub/dataset/.skills/workflow/*/scripts/host/`, then `pnpm mirrors:regenerate` for the installed copies) — the `host-adapter` suite asserts the directories stay identical.

Every `.mjs` file in `scripts/host/` is loaded by `loadAdapters` as a candidate adapter, so a stray helper or test placed there is recorded broken, not run — keep helpers and tests outside the directory.

## The eight methods

`INTERFACE_METHODS` (exported by `index.mjs`, re-exported from `adapter-kit.mjs`) is this list, in order:

| Method            | Side (ADR-018) | Contract                                                                                                                             |
| ----------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `readCard`        | pm-tool        | `readCard(id, { repo, fields })` — no `fields`: `{ body }`, the card text exactly as stored; `fields`: an object with those keys, spelled as `gh issue view --json` spells them (`number`, `url`, `title`, `body`, `labels` as `[{ name }]`, `state` `OPEN \| CLOSED`, `stateReason`) |
| `cardHash`        | pm-tool        | **Not yours to write.** `defineAdapter` derives it from `readCard` with the shared canonicalization; an adapter that defines it is refused |
| `prHead`          | code-host      | `prHead({ pr, repo })` → the PR head as a 40-hex sha; a value that is not a 40-hex sha throws `HostError('invalid-output')` |
| `upsertComment`   | code-host      | `upsertComment({ pr, marker, body, repo })` → `{ action: created \| updated \| unchanged, id, url, marker }`, or `{ error: body-too-long \| marker-ambiguous }` — build it on `upsertByMarker` |
| `concludeCheck`   | code-host      | `concludeCheck({ pr, sha, repo, state, description, targetUrl })` — `state` ∈ `success \| failure \| pending`, posted on the given `sha`; `context` defaults to the adapter's own `checkContext` but is honoured if the caller passes one — cycle callers never do. A well-behaved new adapter refuses to publish when `sha` is not the current PR head, REPORTING `{ published: false }` under its own `checkContext` instead of throwing (the worked example below does this); `github.mjs` posts on whatever `sha` and `context` it is given; `azure-devops.mjs` maps `sha` to its PR iteration and reports `published: false` when the sha is not one of them, but does not require it to be the current head — no cycle caller ever supplies a foreign one. Returns `{ context, sha, state, published, error }` |
| `setPrState`      | code-host      | `setPrState({ pr, repo, label })` — leave exactly one `pr-state:*` label, then read back: `{ applied, removed, confirmed, error }`; cycle callers (`pr-state.mjs`) pass only `stateLabels` values. A well-behaved new adapter refuses a `label` outside `stateLabels` with `confirmed: false` (unknown-label), as the worked example below does; the shipped adapters apply whatever label they are given |
| `merge`           | code-host      | `merge({ pr, repo, strategy, message, headSha? })` — `headSha` (40-hex) pins the merge to the reviewed head (github `--match-head-commit`; azure one PATCH with `lastMergeSourceCommit`), the host refuses a moved head; `strategy` ∈ `squash \| merge \| rebase`; an unsupported one throws `HostError('unsupported')`; on success returns `{ merged, pr, strategy }` |
| `closeAndCascade` | pm-tool        | `closeAndCascade({ id, repo, doneState })` — close the card, then each parent whose children (modelled by the host's own parent field/link) are all done, walking up until a parent has an undone child or none exists; `doneState` defaults to the adapter's own closed/done value (e.g. `'Done'` for Azure DevOps, implicit `completed` for GitHub issues); returns `{ closed: [ids], stoppedAt }` — `stoppedAt` is the id that stopped the cascade, or `null` when it closed every ancestor |

On a **local** host (no repository at all, `hostsCode: false`), `repo` is simply ignored by every method — there is nothing to scope to, so adapters accept and drop it (see the `filesystem` worked example below, whose methods never read `repo`).

Optional primitives (`SUPPORT_METHODS`, exported the same way) serve the scope-decision, maintainer-decision, card assignment and `pr-state find` paths:

`defineAdapter` also derives `cardState({ id, repo })` from `readCard` fields (`state`, `stateReason`, `projectItems`): `{ issueState, issueReason, boardState, member }`. Every PM adapter must return those fields in its card view. The board audit uses this one shape, so a new PM tool needs no audit changes.

Run `node .claude/skills/pair-workflow-cycle/scripts/board-audit.mjs --repo owner/repo` to report board drift. Add `--apply` to repair it, then run the report again. A missing board, unsupported state, or ambiguous PR link is a `gaps` entry; an ambiguous link (a same-repository PR whose links name several cards) is `pr-link-ambiguous` with the PR numbers and candidate card ids, and is never written. GitHub installations set `story-label` in `way-of-working.md` to include manual stories without the `## Story Statement` heading; the GitHub board is `pm-project` (full project title or number), else the one open project linked to the repository; anything else is a `board-unconfigured` or `board-unresolved` gap, never a guess from prose. The repository's `pair-board-sync.yml` invokes the same transition script on issue and PR events. A same-repository PR by a writer links its card by `Closes/Fixes/Resolves #N` or a branch carrying `#N` not followed by a letter or digit; any other id (`AB#N` included) links only through exactly one `Refs: <ID>` line — and all of a PR's links must name ONE card (several distinct links are ambiguous: no card). One selection (`selectLink(prLinks(…))` in the adapter kit) serves the workflow's selector (`board-event.mjs`) and every code host's `linkedPr`; a `Refs:` id is passed with `--require-card`, so an unknown or foreign id is a successful skip. The workflow passes `--pr-state linked`: the transition follows every PR linking the card (`linkedPr`: merged wins, then open, then closed-unmerged), so a superseded PR closed unmerged never closes a card another PR still delivers. An install with no board configured gets a `skipped: board-unconfigured` result and a notice, never a failed job; an unresolved board is an audit gap, and a transient resolution error is a failure, never a Status reset. Other code hosts supply their own event trigger.

Board facts come from the adopted view only: GitHub's `pm-project` project, Linear's `linear-project` (or `Project:`) view, Azure's `Area path:`. A card outside that view is not a member, and membership is repaired there. A member with an empty status is initialized to the `Draft` board state. A story closed without completion converges on the tracker's native close (GitHub `not planned`, Linear canceled, Azure `Removed`); a board column for it is written only when `way-of-working.md` declares `` `not-planned-state`: `<column>` ``. Azure enumerates the `## Work Item Type Mapping` User Story type, else both default story types. Each confirmed `--apply` repair is a manual unblock, appended to `.pair/working/runs/<run>/<card>/manual-unblocks.jsonl` for delivery telemetry.

| Method            | Side (ADR-018) | Contract                                                                                                       |
| ----------------- | -------------- | ---------------------------------------------------------------------------------------------------------------- |
| `createCard`      | pm-tool        | `createCard({ repo, title, body })` → returns the created card (adapter-shaped, at least a `url`)               |
| `assignCard`      | pm-tool        | `assignCard({ id, repo, assign })` → `assigned` after read-back, `unchanged` for a no-op, `held` with `owners` when an implicit claim meets another owner, or `warning` with `reason` when a write cannot be confirmed. Omitted `assign` and `me` claim as the authenticated login. `@me` and a login explicitly replace owners and record the displaced owners on the card. `none` skips all host access and `unassign` clears owners. |
| `findCards`       | pm-tool        | `findCards({ repo, search })` → an array of matching cards                                                       |
| `listCards`       | pm-tool        | `listCards({ repo })` → all user-story cards as `{ id }` rows for the board audit; paginate instead of silently truncating |
| `childCards` | pm-tool | `childCards({ id, repo })` → direct children as `{ id, closed? }[]` |
| `blockedBy` | pm-tool | `blockedBy({ id, repo })` → card identifiers from incoming native dependency links |
| `linkedPr`        | code-host      | `linkedPr({ id, repo })` → `open`, `merged`, `closed-unmerged`, `none`, `unknown` for unreadable linkage, or `{ gap: 'pr-link-ambiguous', prs, candidates }` when a PR mentioning the card links several cards (`resolveLinked` in the adapter kit); only same-repository PRs count (a fork's PR never links); several linked PRs resolve merged > open > closed-unmerged; read the PR listing once per adapter instance; the audit treats `unknown` as a gap |
| `workflowPr` | code-host | `workflowPr({ id, repo })` → the unique linked PR number. Throws when absent or ambiguous. |
| `workflowActor` | code-host | `workflowActor()` → `{ login, human }` for the authenticated caller. |
| `workflowPrDetails` | code-host | `workflowPrDetails({ pr, repo })` → `{ pr, head, author, branch, base, baseSha, headRepository, baseRepository, merged, mergeCommit, draft }` for the linked PR. |
| `workflowRepositoryMatches` | code-host | `workflowRepositoryMatches({ url, repository })` → whether the remote URL identifies the given repository. |
| `workflowBaseUpdate` | code-host | `workflowBaseUpdate({ pr, expectedHead, repo })` → `required` when policy requires an update and the PR is behind, `current` otherwise, or `{ headChanged: true }` if the PR head differs from `expectedHead`; throws when policy or base evidence is unreadable or changes during the check. |
| `workflowReviews` | code-host | `workflowReviews({ pr, repo })` → native reviews as `{ login, human, at, state, head, body }` rows. |
| `workflowReviewIdentity` | code-host | `workflowReviewIdentity({ repo })` → the review identity from the repository variable, or `null` after confirming its absence when no machine identity is declared locally. |
| `workflowApprovalToken` | code-host | `workflowApprovalToken({ repo, head, author, comment })` → whether the adopted solo approval policy recognizes the author’s comment for this head. |
| `readPermission`  | code-host      | `readPermission({ repo, user })` → the user's current repository role (`admin`, `maintain`, `write`, …) or `null` when unreadable; the board workflow authorizes only admin/maintain/write |
| `syncEpic`        | pm-tool        | `syncEpic({ id, repo })` → `{ confirmed, parent?, changed?, gap?, error? }`; finds the existing parent and its children, then lists and ticks the epic's Sub-Issues checklist. It never sets a parent |
| `updateCard`      | pm-tool        | `updateCard({ repo, id, body })` → `{ id }`                                                                       |
| `parseCardRef`    | pm-tool        | `parseCardRef(ref, { repo })` → `{ id, number, inScope }` or `null` when `ref` is not a card reference; a bare id (`572`, `#572`, `IN-01`) is the bound tracker's own card (`inScope: true`). The ONE validator of a card id (`--root`, `--story`) — an unsafe id throws `HostError('invalid-input')` |
| `listCardComments` | pm-tool      | `listCardComments({ id, repo })` → an array of `{ id, body, url, authorLogin, authorIsUser }` on the CARD's thread. Maintainer decisions (`cycle-state.mjs decisions`); absent ⇒ the card is not a decision source |
| `listComments`    | code-host      | `listComments({ pr, repo })` → an array of `{ id, body, url, authorLogin?, authorIsUser? }` — the author as the host reports it; a maintainer decision is accepted only with both |
| `readComment`     | code-host      | `readComment({ id, repo })` → `{ body, authorLogin, authorIsUser, pr }`                                           |
| `parseCommentRef` | code-host      | `parseCommentRef(ref, { repo })` → `{ pr, id, inScope }` or `null`                                                |
| `commentRef`      | code-host      | `commentRef({ repo, pr, id })` → the comment's URL string                                                         |
| `readCheck`       | code-host      | `readCheck({ sha, repo, context })` → the check's state string, or `null` when absent                            |
| `readCheckRun`    | code-host      | `readCheckRun({ sha, repo, context })` → the conclusion of the most recent check RUN of that name (`pending` while in flight), or `null` when none — for a required check published as a workflow job rather than a commit status. `merge` stage: consulted when `readCheck` is `null` |
| `readCiChecks`    | code-host      | `readCiChecks({ sha, repo })` → every CI check on that head as `[{ name, conclusion }]`, `conclusion` ∈ `success` \| `failure` \| `pending` (check runs AND commit statuses on GitHub; non-pair PR statuses of the head's iteration on Azure). Read by the merge stage (`ci-not-green`); absent ⇒ no CI evidence either way |
| `workflowCi` | code-host | `workflowCi({ sha, base, repo })` → `green`, `red` or `pending` for mechanical contexts required by classic protection and active rulesets on the linked PR’s base. An app-pinned context requires evidence from that GitHub App. |
| `readLabels`      | code-host      | `readLabels({ pr, repo })` → an array of label name strings                                                       |
| `setClassification` | code-host   | `setClassification({ pr, repo, family, value })` — `family` ∈ `risk \| cost`; leaves exactly one `<family>:<value>` label of that family, the family's other values removed, then reads back: `{ applied, removed, confirmed, error }`, like `setPrState`. An out-of-enum `family`/`value` throws `HostError('invalid-input')` before any write. Written by `pr-state.mjs conclude` (`--tier`/`--cost`) — the review is the only writer of a PR's classification tags (pr-states.md) |
| `commentOnCard`   | pm-tool        | `commentOnCard({ id, marker, body, repo })` → the marker-keyed upsert result (`{ action, id, url, marker }` or `{ error }`) on the CARD's thread, never the PR's. `merge` stage: the park comment |
| `resolveUser`     | pm-tool        | `resolveUser()` → the login the tracker's CLI is authenticated as (`--assignee @me`); a tracker with no user (filesystem) leaves it out and `@me` HALTs `not-implemented` naming `resolveUser` |
| `setBoardState`   | pm-tool        | `setBoardState({ id, state, repo })` → `{ applied, confirmed, error }`; writes the card's board `Status` and reads it back. A card that is not a board item, sits on several boards or lacks the option is `confirmed: false` with the reason, never a silent skip. `merge` stage: `Done` after the merge |
| `ensureBoardMembership` | pm-tool | `ensureBoardMembership({ id, repo })` → `{ confirmed, error? }`; explicit hosts add then read back, implicit hosts confirm the card exists. Missing board configuration returns a reported gap |
| `closeCard`       | pm-tool        | `closeCard({ id, repo, reason })` → `{ confirmed, error? }` with `reason` = `merged` or `unmerged`; read back the result, and report an unsupported state as a gap |

Omit one and only the feature that needs it fails, typed `not-implemented` with the method name. Their shapes are the shipped adapters' (`github.mjs`, `azure-devops.mjs`, `filesystem.mjs`).

Also expose `checkContext` (the check name, `pair-review`), `stateLabels` (the three `pr-state:*` labels) and `errorPrefix` (a short tag the cycle puts in its failure reasons, e.g. `gh`, `az`).

## The rules every adapter keeps

- **CLI-first.** Every method is a CLI spawn through `runCli` from `adapter-kit.mjs`. No MCP, no HTTP client, no network module. List the CLIs in `binaries: []` only for a local tracker with no CLI — its methods take a stub or nothing through `transport.<x>`, with a `PAIR_<CLI>_BIN` override only mattering when `binaries` is non-empty.
- **No credentials.** Never read, write, store or print a token. The CLI authenticates itself from its own configuration. One exception, for a tool with no CLI of its own (`linear.mjs`, ADR-026 amendment 2026-10-25): the spawned shell expands the key from the environment (`$LINEAR_API_KEY`) into a header it hands `curl` on a file descriptor — the adapter still never reads it, it is never an argv element, and its absence is `host-unconfigured` naming the variable.
- **Take the transport from `create(transport)`.** A test's stub binary comes in there (`transport.<cli>Bin`), with an env override (`PAIR_<CLI>_BIN`) and the bare CLI name as fallbacks. The cycle scripts never name a binary.
- **Fail typed.** Throw `HostError` (`failed`, `invalid-json`, `invalid-output`, `unsupported`). `merge`'s `MERGE_STRATEGIES` (exported by `adapter-kit.mjs`) is the only accepted set of `strategy` values, and both shipped adapters enforce it — an unsupported `strategy` throws `unsupported`. `concludeCheck`'s `CHECK_STATES` (same export) is what a well-behaved new adapter refuses a `state` outside of, as the worked example below does; the shipped adapters pass `state` through unchecked — `pr-state.mjs conclude`, the only cycle caller, passes only `success | failure`. Any other exception is reported as an adapter bug, with the method name.

## Registering the host for a project

Declare it in `.pair/adoption/tech/way-of-working.md`. `index.mjs` resolves the pair once per coordinator start, using ADR-018's rules ([way-of-working / PM-tool + code-host resolution](../../technical-standards/ai-development/skill-conventions/way-of-working-pm-resolution.md)):

```markdown
- `pm-tool`: `<id>`            ← or the prose "<Tool> is adopted for project management."

## Git Workflow

- `code-host`: `<id>`          ← only when the code lives on a different tool
```

- The value matches the adapter's `id` or one of its `aliases` (omitted `aliases` default to `[id]`), case- and separator-insensitively.
- `hostsCode` defaults to `true` when omitted from `defineAdapter`. `hostsCode: false` (a tracker with no repositories) means `code-host` has to be declared. Without it, every PR operation fails `code-host-undeclared`.
- A declared value with no adapter file stops the coordinator with `host-unsupported`, naming the value and the implemented set. The cycle never falls back to GitHub.
- The coordinator binds with `cycle-state.mjs bind-hosts --dir <run/story dir>`. That writes `.host-binding.json`, and every later call naming the directory reuses it, even after way-of-working changes mid-cycle.

## Worked example — a filesystem sandbox

The real Filesystem PM adapter ships as `scripts/host/filesystem.mjs` (PM side only: cards are the files of `.pair/adoption/product/backlog/`, PRs go to the declared `code-host` — see [filesystem-implementation.md](filesystem-implementation.md#unattended-loop-pair-run)); read it for a production-grade local tracker. The example below is a deliberately trivial sandbox that keeps cards AND PRs as local files, to show the whole interface in one screen. The `host-adapter` suite copies the block **verbatim** over `filesystem.mjs` in a scratch copy of the directory and runs it, so the example has to keep working — never install it over the shipped adapter.

<!-- worked-example:filesystem -->
```js
// filesystem.mjs — cards as <root>/cards/<id>.md, PRs as <root>/prs/<n>.json. No CLI, no network.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineAdapter, upsertByMarker, HostError } from './adapter-kit.mjs'

const LABELS = ['pr-state:to-be-reviewed', 'pr-state:ready-to-merge', 'pr-state:not-approved']

export default defineAdapter({
  id: 'filesystem',
  hostsCode: false,
  binaries: [],
  create(transport = {}) {
    const root = transport.root ?? join(process.cwd(), '.pair', 'fs-host')
    const card = id => join(root, 'cards', `${id}.md`)
    const prFile = pr => join(root, 'prs', `${pr}.json`)
    const readPr = pr => (existsSync(prFile(pr)) ? JSON.parse(readFileSync(prFile(pr), 'utf8')) : { head: null, comments: [], checks: [], labels: [] })
    const writePr = (pr, data) => {
      mkdirSync(join(root, 'prs'), { recursive: true })
      writeFileSync(prFile(pr), JSON.stringify(data))
    }
    return {
      checkContext: 'pair-review',
      stateLabels: LABELS,
      errorPrefix: 'fs',
      readCard(id, { fields } = {}) {
        if (!existsSync(card(id))) throw new HostError('failed', { command: `read card ${id}`, detail: 'no such card' })
        const body = readFileSync(card(id), 'utf8')
        return fields ? Object.fromEntries(fields.map(f => [f, { number: Number(id), url: card(id), title: body.split('\n')[0], body }[f]])) : { body }
      },
      prHead: ({ pr }) => {
        const head = readPr(pr).head
        if (!/^[0-9a-f]{40}$/.test(head ?? '')) throw new HostError('invalid-output', { command: `pr ${pr} head`, detail: 'not a 40-hex sha' })
        return head
      },
      upsertComment({ pr, marker, body }) {
        const data = readPr(pr)
        return upsertByMarker({
          marker,
          body,
          max: 65536,
          list: () => data.comments,
          update: (hit, full) => {
            hit.body = full
            writePr(pr, data)
            return hit
          },
          create: full => {
            const c = { id: data.comments.length + 1, body: full, url: `${prFile(pr)}#${data.comments.length + 1}` }
            data.comments.push(c)
            writePr(pr, data)
            return c
          },
        })
      },
      concludeCheck({ pr, sha, state }) {
        // A state outside the three CHECK_STATES is a caller bug, not a reportable outcome: it throws.
        if (!['success', 'failure', 'pending'].includes(state)) throw new HostError('unsupported', { message: `check state ${JSON.stringify(state)} (expected success | failure | pending)`, method: 'concludeCheck' })
        // The check always speaks under its OWN context (checkContext), never a caller-supplied one,
        // and only ever lands on the PR's current head — anything else is REPORTED, never thrown.
        const context = 'pair-review'
        const data = readPr(pr)
        if (data.head !== sha) return { context, sha, state, published: false, error: 'not-head' }
        data.checks.push({ sha, state, context })
        writePr(pr, data)
        return { context, sha, state, published: true, error: null }
      },
      setPrState({ pr, label }) {
        // A label outside stateLabels is refused before anything is read back or written.
        if (!LABELS.includes(label)) return { applied: null, removed: [], confirmed: false, error: 'unknown-label' }
        const data = readPr(pr)
        const removed = data.labels.filter(l => LABELS.includes(l) && l !== label)
        data.labels = [...data.labels.filter(l => !LABELS.includes(l)), label]
        writePr(pr, data)
        return { applied: label, removed, confirmed: true, error: null }
      },
      merge({ pr, strategy = 'squash' }) {
        // An unsupported strategy is a caller bug, not a reportable outcome: it throws.
        if (!['squash', 'merge', 'rebase'].includes(strategy)) throw new HostError('unsupported', { message: `merge strategy ${JSON.stringify(strategy)} (expected squash | merge | rebase)`, method: 'merge' })
        writePr(pr, { ...readPr(pr), merged: strategy })
        return { merged: true, pr: Number(pr), strategy }
      },
      closeAndCascade({ id }) {
        writeFileSync(card(id), readFileSync(card(id), 'utf8') + '\n<!-- closed -->\n')
        return { closed: [Number(id)], stoppedAt: null }
      },
    }
  },
})
```

A minimal test proving it end to end — copy it beside your own adapter's tests as a starting point (it never needs the shipped `host-adapter` suite). It gives the adapter an **isolated root** (`transport.root`, a fresh temp directory) rather than the adapter's own `process.cwd()`-relative default, so running it never reads or writes anything under the caller's own `.pair/` and is safe to repeat:

<!-- worked-example:minimal-test -->
```js
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAdapters, resolveHosts, bindHosts } from '../scripts/host/index.mjs'

const SHA = 'a'.repeat(40)

test('the filesystem worked example resolves and serves a PR operation end to end', async () => {
  const hostDir = fileURLToPath(new URL('../scripts/host/', import.meta.url))
  const { adapters, broken } = await loadAdapters(hostDir)
  assert.equal(broken.size, 0, JSON.stringify([...broken.entries()]))
  const registry = { adapters, broken }
  const declaration = '- `pm-tool`: `filesystem`\n\n## Git Workflow\n\n- `code-host`: `filesystem`\n'
  const { pmTool, codeHost } = resolveHosts({ text: declaration, registry })
  const root = mkdtempSync(join(tmpdir(), 'filesystem-host-')) // isolated: nothing under the caller's cwd
  const { code } = bindHosts({ binding: { pmTool, codeHost }, registry, transport: { root } })
  const created = code.upsertComment({ pr: 1, marker: '<!-- m -->', body: '<!-- m -->\nhi' })
  assert.equal(created.action, 'created')
  mkdirSync(join(root, 'prs'), { recursive: true })
  writeFileSync(join(root, 'prs', '1.json'), JSON.stringify({ head: SHA, comments: [], checks: [], labels: [] }))
  const merged = code.merge({ pr: 1 })
  assert.equal(merged.merged, true)

  // merge: a strategy outside squash | merge | rebase throws HostError('unsupported'), never merges.
  assert.throws(() => code.merge({ pr: 1, strategy: 'fast-forward' }), e => e.kind === 'unsupported', 'merge must refuse an unsupported strategy')

  // concludeCheck: a state outside success | failure | pending throws HostError('unsupported'), never publishes.
  assert.throws(() => code.concludeCheck({ pr: 1, sha: SHA, state: 'bogus' }), e => e.kind === 'unsupported', 'concludeCheck must refuse an unsupported state')

  // prHead: only a 40-hex sha is a valid head — anything else is a typed failure, never null.
  assert.throws(() => code.prHead({ pr: 2 }), e => e.kind === 'invalid-output', 'prHead on a PR with no head must throw invalid-output')

  // setPrState: a label outside stateLabels is refused, never silently confirmed.
  const rejected = code.setPrState({ pr: 1, label: 'pr-state:bogus' })
  assert.equal(rejected.confirmed, false)
  assert.equal(rejected.error, 'unknown-label')

  // concludeCheck: always uses the adapter's own checkContext, and reports (never throws) when the
  // sha given is not the PR's current head.
  const offHead = code.concludeCheck({ pr: 1, sha: 'b'.repeat(40), state: 'success', context: 'not-mine' })
  assert.equal(offHead.published, false)
  assert.equal(offHead.context, 'pair-review')
  const onHead = code.concludeCheck({ pr: 1, sha: SHA, state: 'success' })
  assert.equal(onHead.published, true)
})
```

Then declare it. `hostsCode` is `false`, so `code-host` has to be declared too:

```markdown
- `pm-tool`: `filesystem`

## Git Workflow

- `code-host`: `filesystem`
```

The coordinator binds it on its next start.

## Checklist for a real host

1. `scripts/host/<id>.mjs` with the eight methods you write (`cardHash` is derived, never written), `binaries`, `aliases`, `hostsCode`.
2. A recorder stub for its CLI and tests of all eight methods against it, modeled on `host-adapter.test.mjs`'s `fakeAz`. Tests never call a live service.
3. An implementation guide next to this one (`<id>-implementation.md`), carrying the CLI setup and the auth pointer the adapter assumes.
4. The alias row in [way-of-working / PM-tool + code-host resolution](../../technical-standards/ai-development/skill-conventions/way-of-working-pm-resolution.md) if the product has more than one spelling.
5. The file copied into every workflow skill's `scripts/host/`, and `pnpm mirrors:regenerate`.

See also: [The Delivery Cycle](../automation/delivery-cycle.md#7-host-adapters--pm-tool-and-code-host) — where adapters sit in the overall mechanism.
