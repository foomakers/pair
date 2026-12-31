// azure-devops.mjs — the Azure DevOps adapter (US-492 T-5): cards on Azure Boards, pull requests
// on Azure Repos, all through the `az` CLI and its `azure-devops` extension (CLI-first) —
// `az boards` / `az repos` where a verb exists, `az devops invoke` (the extension's own REST
// passthrough) for PR threads, statuses, labels and iterations, which have no `az repos` verb
// (azure-devops-implementation.md § Review Actions).
//
// Conventions (the adoption declares the tool; `az devops configure --defaults organization=…
// project=…` supplies the organization, azure-devops-implementation.md § Essential Setup Steps):
//   repo       `<project>/<repository>` — the two-segment slot the cycle scripts pass as `--repo`.
//   comment id `<threadId>:<commentId>` — a PR comment lives inside a thread.
//   check      a PR status (`context.name` = pair-review, `genre` = pair) bound to the iteration
//              whose source commit is the verified head — the exact-head rule of pr-states.md.
//   labels     PR labels (tags), the same `pr-state:*` vocabulary pr-states.md defines.
// Limitations, stated rather than hidden: `merge` supports `squash` and `merge` (no `rebase` flag on
// `az repos pr update`); `createCard` creates the adopted `## Work Item Type Mapping` User Story type,
// else `User Story`; `listCards` enumerates that type, else both default story types (Scrum `Product
// Backlog Item`, Agile `User Story`); `closeAndCascade` writes the caller's Done-mapped state literal
// (default `Done`), per canonical-states.md, and `closeCard` the `## State Mapping` Done state (else
// `Done`) or the native `Removed`. Board membership is the adopted `Area path:` (a work item outside it is
// absent from the team's board; membership writes `--area`), else implicit.
// Scope-decision marker: System.Description is an HTML long-text field — WIQL allows only Contains
// Words / Not Contains Words / Is Empty / Is Not Empty on it, and the hidden `<!-- pair:scope-decision:<hex> -->`
// comment is not guaranteed to survive the service's HTML save. So `createCard` also writes the
// ordinary tag `pair-scope-decision-<hex>` (System.Tags, present in every process), `findCards` looks
// the marker up by `[System.Tags] CONTAINS` on that tag, and a card read back carries the marker
// re-derived from the tag when the stored description lost it. Any other search uses Contains Words.
// REST shapes and api-versions follow the Azure DevOps REST 7.1 reference; this adapter is proven
// against a recorder stub, not a live organization (US-492 tests).
//
// Transport: `az` from PATH, or `transport.azBin` / PAIR_AZ_BIN (a test's recorder). `az`
// authenticates itself (`az login` / `az devops login`); this file never reads a token or PAT.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineAdapter, assertBranchName, runCli, parseJson, HostError, upsertByMarker, CLASSIFICATION_FAMILIES, updateEpicBody, adoptionText, cardTypeOf, stateMapOf, prLinks, resolveLinked } from './adapter-kit.mjs'

export const CHECK_CONTEXT = 'pair-review'
export const CHECK_GENRE = 'pair'
export const STATE_LABELS = ['pr-state:to-be-reviewed', 'pr-state:ready-to-merge', 'pr-state:not-approved']
// A conservative cap, equal to GitHub's: the Azure DevOps REST reference states no PR-comment size
// limit this story could verify, so the adapter refuses the same size the GitHub path refuses.
export const MAX_COMMENT_CHARS = 65536
export const CARD_TYPE = 'User Story'
const SHA_RE = /^[0-9a-f]{40}$/
const CARD_URL_RE = /^https:\/\/dev\.azure\.com\/([^/]+)\/([^/]+)\/_workitems\/edit\/(\d+)$/
const COMMENT_URL_RE = /^https:\/\/dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/?#]+)\/pullrequest\/(\d+)\?discussionId=(\d+)#(\d+)$/
const MARKER_RE = /<!-- pair:scope-decision:([0-9a-f]{32}) -->/
const MARKER_ONLY_RE = /^<!-- pair:scope-decision:([0-9a-f]{32}) -->$/
const TAG_RE = /^pair-scope-decision-([0-9a-f]{32})$/i
const markerTag = hex => `pair-scope-decision-${hex}`
const STATE_TO_AZ = { success: 'succeeded', failure: 'failed', pending: 'pending' }
const STATE_FROM_AZ = { succeeded: 'success', failed: 'failure', pending: 'pending', error: 'failure' }
// REST api-versions per resource (Azure DevOps REST 7.1 reference).
const API = { pullRequestThreads: '7.1', pullRequestThreadComments: '7.1', pullRequestIterations: '7.1', pullRequestStatuses: '7.1-preview.1', pullRequestLabels: '7.1-preview.1', pullRequests: '7.1' }

const DEFAULT_STORY_TYPES = ['Product Backlog Item', 'User Story']
const areaOf = text => /`azure-area-path`\s*:\s*`([^`]+)`/.exec(text)?.[1] ?? /\bArea path:\s*(.+?)\.?[ \t]*$/m.exec(text)?.[1] ?? null
const DEFAULT_TYPE_MAPPING = [['Initiative', 'Epic'], ['Epic', 'Feature']]
// `[pair concept, work item type]` rows of the adopted table.
const typeMappingOf = text => {
  const section = /^##\s+Work Item Type Mapping\s*$([\s\S]*?)(?=^##\s|$(?![\s\S]))/m.exec(text)?.[1] ?? ''
  return section.split('\n').map(l => l.split('|').map(x => x.trim())).filter(c => c.length > 3 && c[2]).map(c => [c[1], c[2]])
}
const wiqlString = s => `'${String(s).replace(/'/g, "''")}'`

const splitRepo = repo => {
  const [project, repository] = String(repo ?? '').split('/')
  return { project: project || undefined, repository: repository || undefined }
}

export default defineAdapter({
  id: 'azure-devops',
  aliases: ['azure-boards', 'azure-repos'],
  hostsCode: true,
  binaries: ['az'],
  create(transport = {}) {
    const bin = transport.azBin || process.env.PAIR_AZ_BIN || 'az'
    const az = args => {
      const command = args.slice(0, 3).join(' ')
      const method = args.indexOf('--http-method')
      const replaySafe = ['boards work-item show', 'boards query --wiql', 'repos pr show', 'repos pr list', 'repos ref list'].includes(command) ||
        (args[0] === 'devops' && args[1] === 'invoke' && method >= 0 && String(args[method + 1]).toUpperCase() === 'GET')
      return runCli({ bin, args, label: 'az', replaySafe, sleep: transport.sleep, now: transport.now, quota: transport.quota })
    }
    const azJson = (args, what) => parseJson(az([...args, '--output', 'json']), { command: `az ${what}` })
    const adoption = transport.wayOfWorking ?? adoptionText(process.cwd())
    const area = areaOf(adoption)
    const adoptedTypes = typeMappingOf(adoption)
    const storyType = adoptedTypes.find(([concept]) => concept === 'User Story')?.[1] ?? null
    const typeMapping = [...adoptedTypes, ...DEFAULT_TYPE_MAPPING.filter(([concept]) => !adoptedTypes.some(([adopted]) => adopted === concept))]
    const doneState = stateMapOf(adoption).done ?? 'Done'
    const inArea = wi => {
      const path = String(wi?.fields?.['System.AreaPath'] ?? '')
      return !area || path === area || path.startsWith(`${area}\\`)
    }

    // `az devops invoke` — a body travels through a private temp file (`--in-file`), never argv.
    const invoke = ({ resource, repo, route = {}, method = 'GET', body }) => {
      const { project, repository } = splitRepo(repo)
      if (!project || !repository) throw new HostError('unsupported', { message: `azure-devops: repo must be <project>/<repository>, got ${JSON.stringify(repo)}` })
      const params = { project, repositoryId: repository, ...route }
      const args = ['devops', 'invoke', '--area', 'git', '--resource', resource, '--route-parameters', ...Object.entries(params).map(([k, v]) => `${k}=${v}`), '--http-method', method, '--api-version', API[resource]]
      let dir
      try {
        if (body !== undefined) {
          dir = mkdtempSync(join(tmpdir(), 'pair-az-'))
          writeFileSync(join(dir, 'body.json'), JSON.stringify(body), { mode: 0o600 })
          args.push('--in-file', join(dir, 'body.json'))
        }
        const out = az([...args, '--output', 'json'])
        return out.trim() ? parseJson(out, { command: `az devops invoke ${resource}` }) : null
      } finally {
        if (dir) rmSync(dir, { recursive: true, force: true })
      }
    }

    const cardId = ref => {
      const m = CARD_URL_RE.exec(String(ref))
      return m ? m[3] : String(ref)
    }
    const showCard = (id, expand) => azJson(['boards', 'work-item', 'show', '--id', cardId(id), ...(expand ? ['--expand', expand] : [])], 'boards work-item show')
    const orgOf = wi => /^https:\/\/dev\.azure\.com\/([^/]+)\//.exec(String(wi?.url ?? ''))?.[1]
    const cardUrl = wi => `https://dev.azure.com/${orgOf(wi)}/${wi?.fields?.['System.TeamProject']}/_workitems/edit/${wi?.id}`
    const tagsOf = wi => String(wi?.fields?.['System.Tags'] ?? '').split(';').map(tag => tag.trim()).filter(Boolean)
    const typeOf = wi => {
      const native = wi?.fields?.['System.WorkItemType']
      const concept = typeMapping.find(([, type]) => type === native)?.[0]
      return cardTypeOf({ nativeType: concept ?? native, body: bodyOf(wi) })
    }
    // The description, with the scope-decision marker restored from its tag when the save dropped it.
    const bodyOf = wi => {
      const body = String(wi?.fields?.['System.Description'] ?? '')
      if (MARKER_RE.test(body)) return body
      const hex = tagsOf(wi).map(tag => TAG_RE.exec(tag)?.[1]).find(Boolean)
      return hex ? `<!-- pair:scope-decision:${hex.toLowerCase()} -->${body}` : body
    }
    const asCard = wi => {
      const state = wi?.fields?.['System.State'] ?? null
      return { number: wi?.id, url: cardUrl(wi), title: wi?.fields?.['System.Title'], body: bodyOf(wi), labels: tagsOf(wi).map(name => ({ name })), state: state === doneState || state === 'Removed' ? 'CLOSED' : 'OPEN', stateReason: state === 'Removed' ? 'NOT_PLANNED' : state === doneState ? 'COMPLETED' : null, projectItems: state && inArea(wi) ? [{ status: { name: state } }] : [] }
    }
    const relatedIds = (wi, rel) => (wi?.relations ?? []).filter(r => r.rel === rel).map(r => Number(/\/workItems\/(\d+)$/i.exec(String(r.url))?.[1])).filter(Number.isInteger)

    const prShow = pr => azJson(['repos', 'pr', 'show', '--id', String(pr)], 'repos pr show')
    const webUrls = new Map()
    const prWebUrl = pr => {
      if (!webUrls.has(pr)) webUrls.set(pr, String(prShow(pr)?.repository?.webUrl ?? ''))
      return webUrls.get(pr)
    }
    const threadUrl = (pr, threadId, commentId) => `${prWebUrl(pr)}/pullrequest/${pr}?discussionId=${threadId}#${commentId}`

    // The comment's author and the timestamps that prove it unedited (US-647): a person, not a service/build identity —
    // Azure DevOps subject descriptors of users are `aad.` (Entra ID) or `msa.` (Microsoft account). Never edited ⇔ the
    // content-update stamp equals the publication stamp (`lastContentUpdatedDate`, which a reaction or a status change does not move).
    const authorOf = c => ({ authorLogin: c?.author?.uniqueName, authorIsUser: !!c?.author && !c.author.isContainer && /^(aad|msa)\./.test(String(c.author.descriptor ?? '')), createdAt: c?.publishedDate, updatedAt: c?.lastContentUpdatedDate })
    const listComments = ({ pr, repo }) => {
      const threads = invoke({ resource: 'pullRequestThreads', repo, route: { pullRequestId: pr } })?.value ?? []
      const out = []
      for (const t of threads) {
        if (t.isDeleted) continue
        for (const c of t.comments ?? []) {
          if (c.isDeleted || c.commentType === 'system') continue
          out.push({ id: `${t.id}:${c.id}`, body: String(c.content ?? ''), url: threadUrl(pr, t.id, c.id), ...authorOf(c) })
        }
      }
      return out
    }
    const iterationOf = ({ pr, repo, sha }) => {
      const its = invoke({ resource: 'pullRequestIterations', repo, route: { pullRequestId: pr } })?.value ?? []
      const hit = its.filter(i => i?.sourceRefCommit?.commitId === sha).pop()
      if (!hit) throw new HostError('invalid-output', { message: `azure-devops: ${sha} is not an iteration of PR ${pr}`, method: 'concludeCheck' })
      return hit.id
    }
    const readCheck = ({ pr, repo, sha, context = CHECK_CONTEXT }) => {
      const iteration = iterationOf({ pr, repo, sha })
      const own = (invoke({ resource: 'pullRequestStatuses', repo, route: { pullRequestId: pr } })?.value ?? []).filter(s => s?.context?.name === context && s?.context?.genre === CHECK_GENRE && s.iterationId === iteration)
      return own.length ? (STATE_FROM_AZ[own[own.length - 1].state] ?? String(own[own.length - 1].state)) : null
    }
    // AL: every PR status posted for the iteration of this head that is not pair's own, folded to success | failure | pending
    // (Azure policy evaluations are not read: a required build policy that has not posted a status is not visible here).
    const AZ_CI = { succeeded: 'success', notApplicable: 'success', failed: 'failure', error: 'failure', pending: 'pending', notSet: 'pending' }
    const readCiChecks = ({ pr, repo, sha }) => {
      const iteration = iterationOf({ pr, repo, sha })
      const latest = new Map()
      for (const st of invoke({ resource: 'pullRequestStatuses', repo, route: { pullRequestId: pr } })?.value ?? []) {
        if (st?.iterationId !== undefined && st.iterationId !== iteration) continue
        if (st?.context?.genre === CHECK_GENRE) continue
        latest.set(`${st?.context?.genre ?? ''}/${st?.context?.name ?? ''}`.replace(/^\//, ''), AZ_CI[st.state] ?? 'failure')
      }
      return [...latest].map(([name, conclusion]) => ({ name, conclusion }))
    }
    const readLabels = ({ pr, repo }) => (invoke({ resource: 'pullRequestLabels', repo, route: { pullRequestId: pr } })?.value ?? []).filter(l => l.active !== false).map(l => String(l.name))

    return {
      checkContext: CHECK_CONTEXT,
      stateLabels: STATE_LABELS,
      errorPrefix: 'az',

      // ── card side (Azure Boards) ──
      readCard(id, { fields } = {}) {
        const wi = showCard(id)
        if (!fields) return { body: bodyOf(wi) }
        const assigned = wi?.fields?.['System.AssignedTo']
        const login = typeof assigned === 'string' ? /<([^>]+)>\s*$/.exec(assigned)?.[1] ?? assigned.trim() : assigned?.uniqueName
        const card = { ...asCard(wi), assignees: login ? [{ login }] : [], createdAt: wi?.fields?.['System.CreatedDate'], ...(fields.includes('cardType') && { cardType: typeOf(wi) }) }
        return Object.fromEntries(fields.map(f => [f, card[f]]))
      },
      findCards({ repo, search }) {
        const { project } = splitRepo(repo)
        const q = s => String(s).replace(/'/g, "''")
        const hex = MARKER_ONLY_RE.exec(String(search ?? '').trim())?.[1]
        const match = hex ? `[System.Tags] CONTAINS '${markerTag(hex)}'` : `[System.Description] CONTAINS WORDS '${q(search)}'`
        const wiql = `SELECT [System.Id], [System.Title], [System.Description], [System.Tags], [System.TeamProject] FROM WorkItems WHERE [System.TeamProject] = '${q(project)}' AND ${match}`
        const rows = azJson(['boards', 'query', '--wiql', wiql], 'boards query')
        return (Array.isArray(rows) ? rows : []).map(asCard)
      },
      childCards({ id }) {
        return relatedIds(showCard(id, 'relations'), 'System.LinkTypes.Hierarchy-Forward').map(id => ({ id: String(id) }))
      },
      parentCard({ id }) {
        const [parent] = relatedIds(showCard(id, 'relations'), 'System.LinkTypes.Hierarchy-Reverse')
        if (parent === undefined) return null
        return { id: String(parent), type: typeOf(showCard(parent)) }
      },
      blockedBy({ id }) {
        return relatedIds(showCard(id, 'relations'), 'System.LinkTypes.Dependency-Reverse').map(String)
      },
      listCards({ repo, factoryFacts }) {
        const { project } = splitRepo(repo)
        const types = storyType ? [storyType] : DEFAULT_STORY_TYPES
        const conditions = []
        if (!factoryFacts?.includes('type')) conditions.push(`[System.WorkItemType] IN (${types.map(wiqlString).join(', ')})`)
        if (project) conditions.push(`[System.TeamProject] = ${wiqlString(project)}`)
        if (!conditions.length) conditions.push('[System.TeamProject] = @Project')
        const rows = azJson(['boards', 'query', '--wiql', `SELECT [System.Id] FROM WorkItems WHERE ${conditions.join(' AND ')}`], 'boards query')
        return (Array.isArray(rows) ? rows : []).map(row => ({ id: String(row.id) }))
      },
      linkedPr({ id, repo }) {
        const { project, repository } = splitRepo(repo)
        const scope = [...(project ? ['--project', project] : []), ...(repository ? ['--repository', repository] : [])]
        const rows = azJson(['repos', 'pr', 'list', '--status', 'all', ...scope], 'repos pr list')
        // Same-repository PRs only (Maintainer Decision): a PR from a fork (`forkSource`) never links a card.
        const state = pr => (pr.status === 'completed' ? 'merged' : pr.status === 'active' ? 'open' : pr.status === 'abandoned' ? 'closed-unmerged' : 'unknown')
        return resolveLinked((Array.isArray(rows) ? rows : []).filter(pr => !pr.forkSource).map(pr => ({ number: pr.pullRequestId, links: prLinks({ body: pr.description, branch: pr.sourceRefName }), state: state(pr) })), id)
      },
      createCard({ repo, title, body }) {
        const { project } = splitRepo(repo)
        const hex = MARKER_RE.exec(String(body ?? ''))?.[1]
        const wi = azJson(['boards', 'work-item', 'create', '--type', storyType ?? CARD_TYPE, '--title', title, '--description', body, ...(project ? ['--project', project] : []), ...(hex ? ['--fields', `System.Tags=${markerTag(hex)}`] : [])], 'boards work-item create')
        return { url: cardUrl(wi) }
      },
      updateCard({ id, body }) {
        azJson(['boards', 'work-item', 'update', '--id', cardId(id), '--description', body], 'boards work-item update')
        return { id }
      },
      ensureBoardMembership({ id }) {
        try {
          const wi = showCard(id)
          if (!area) return { confirmed: true, implicit: true }
          if (!inArea(wi)) azJson(['boards', 'work-item', 'update', '--id', cardId(id), '--area', area], 'boards work-item update')
          const confirmed = inArea(showCard(id))
          return { confirmed, error: confirmed ? null : `read-back: work item ${id} is outside area ${area}` }
        } catch (e) {
          return { confirmed: false, error: e.message }
        }
      },
      setBoardState({ id, state }) {
        try {
          const before = showCard(id)?.fields?.['System.State']
          if (before !== state) azJson(['boards', 'work-item', 'update', '--id', cardId(id), '--state', state], 'boards work-item update')
          const now = showCard(id)?.fields?.['System.State']
          return { applied: state, confirmed: now === state, error: now === state ? null : `read-back: state is ${JSON.stringify(now)}` }
        } catch (e) {
          return { applied: state, confirmed: false, error: e.message }
        }
      },
      closeCard({ id, reason }) {
        const state = reason === 'merged' ? doneState : reason === 'unmerged' ? 'Removed' : null
        return state ? this.setBoardState({ id, state }) : { confirmed: false, error: `unknown close reason ${JSON.stringify(reason)}` }
      },
      syncEpic({ id }) {
        try {
          const parent = relatedIds(showCard(id, 'relations'), 'System.LinkTypes.Hierarchy-Reverse')[0]
          if (parent === undefined) return { confirmed: false, gap: 'parent-absent', error: `work item ${id} has no parent` }
          const children = relatedIds(showCard(parent, 'relations'), 'System.LinkTypes.Hierarchy-Forward').map(child => ({ id: String(child), closed: showCard(child)?.fields?.['System.State'] === doneState }))
          const before = bodyOf(showCard(parent))
          const next = updateEpicBody(before, children)
          if (next.trimEnd() !== before.trimEnd()) azJson(['boards', 'work-item', 'update', '--id', String(parent), '--description', next], 'boards work-item update')
          const after = bodyOf(showCard(parent))
          const confirmed = updateEpicBody(after, children).trimEnd() === after.trimEnd()
          return { confirmed, parent, changed: next.trimEnd() !== before.trimEnd(), error: confirmed ? null : `read-back: epic ${parent} checklist differs` }
        } catch (e) {
          return { confirmed: false, gap: 'epic-sync-failed', error: e.message }
        }
      },
      // US-523: Azure Boards labels are work-item tags (`System.Tags`, `;`-separated) — added once, READ BACK.
      // Reported, never thrown, like the board write.
      labelCard({ id, label }) {
        try {
          const tags = tagsOf(showCard(id))
          if (!tags.includes(label)) azJson(['boards', 'work-item', 'update', '--id', cardId(id), '--fields', `System.Tags=${[...tags, label].join('; ')}`], 'boards work-item update')
          const has = tagsOf(showCard(id)).includes(label)
          return { applied: label, confirmed: has, error: has ? null : `read-back: tag ${JSON.stringify(label)} is not on work item ${cardId(id)}` }
        } catch (e) {
          return { applied: label, confirmed: false, error: e.message }
        }
      },
      // US-523: remove one tag from `System.Tags` (an attended completion clears `needs-review`), READ BACK. Reported, never thrown.
      unlabelCard({ id, label }) {
        try {
          const tags = tagsOf(showCard(id))
          if (tags.includes(label)) azJson(['boards', 'work-item', 'update', '--id', cardId(id), '--fields', `System.Tags=${tags.filter(t => t !== label).join('; ')}`], 'boards work-item update')
          const has = tagsOf(showCard(id)).includes(label)
          return { removed: label, confirmed: !has, error: has ? `read-back: tag ${JSON.stringify(label)} is still on work item ${cardId(id)}` : null }
        } catch (e) {
          return { removed: label, confirmed: false, error: e.message }
        }
      },
      parseCardRef(ref, { repo } = {}) {
        const bare = /^#?(\d+)$/.exec(String(ref ?? ''))
        if (bare) return { id: bare[1], number: Number(bare[1]), inScope: true }
        const m = CARD_URL_RE.exec(String(ref ?? ''))
        return m ? { id: m[3], number: Number(m[3]), inScope: m[2] === splitRepo(repo).project } : null
      },
      // Recursive Parent Cascade Logic (azure-devops-implementation.md): the card takes the Done
      // state; a parent whose children are ALL in it takes it too, up the hierarchy.
      closeAndCascade({ id, doneState: target = doneState }) {
        const setDone = n => azJson(['boards', 'work-item', 'update', '--id', String(n), '--state', target], 'boards work-item update')
        setDone(cardId(id))
        const closed = [Number(cardId(id))]
        let child = Number(cardId(id))
        for (;;) {
          const parent = relatedIds(showCard(child, 'relations'), 'System.LinkTypes.Hierarchy-Reverse')[0]
          if (parent === undefined) return { closed, stoppedAt: null }
          const children = relatedIds(showCard(parent, 'relations'), 'System.LinkTypes.Hierarchy-Forward')
          if (children.some(c => showCard(c)?.fields?.['System.State'] !== target)) return { closed, stoppedAt: parent }
          setDone(parent)
          closed.push(parent)
          child = parent
        }
      },

      // ── pull-request side (Azure Repos) ──
      prHead({ pr }) {
        const head = String(prShow(pr)?.lastMergeSourceCommit?.commitId ?? '')
        if (!SHA_RE.test(head)) throw new HostError('invalid-output', { message: `az repos pr show ${pr}: head is not a 40-hex sha: ${JSON.stringify(head)}` })
        return head
      },
      listComments,
      upsertComment({ pr, marker, body, repo }) {
        return upsertByMarker({
          marker,
          body,
          max: MAX_COMMENT_CHARS,
          list: () => listComments({ pr, repo }),
          update: (hit, full) => {
            const [threadId, commentId] = String(hit.id).split(':')
            invoke({ resource: 'pullRequestThreadComments', repo, route: { pullRequestId: pr, threadId, commentId }, method: 'PATCH', body: { content: full } })
            return { id: hit.id, url: hit.url }
          },
          create: full => {
            const t = invoke({ resource: 'pullRequestThreads', repo, route: { pullRequestId: pr }, method: 'POST', body: { comments: [{ parentCommentId: 0, content: full, commentType: 1 }], status: 1 } })
            const c = t?.comments?.[0]
            return { id: `${t?.id}:${c?.id}`, url: threadUrl(pr, t?.id, c?.id) }
          },
        })
      },
      readComment({ id, pr, repo }) {
        const [threadId, commentId] = String(id).split(':')
        const t = invoke({ resource: 'pullRequestThreads', repo, route: { pullRequestId: pr, threadId } })
        const c = (t?.comments ?? []).find(x => String(x.id) === String(commentId))
        return { body: c?.content, ...authorOf(c), pr: c ? Number(pr) : null }
      },
      parseCommentRef(ref, { repo } = {}) {
        const m = COMMENT_URL_RE.exec(String(ref ?? ''))
        return m ? { pr: Number(m[4]), id: `${m[5]}:${m[6]}`, inScope: `${m[2]}/${m[3]}` === repo } : null
      },
      commentRef({ pr, id }) {
        const [threadId, commentId] = String(id).split(':')
        return threadUrl(pr, threadId, commentId)
      },
      readCheck,
      readCiChecks,
      readLabels,
      concludeCheck({ pr, sha, repo, state, description, targetUrl, context = CHECK_CONTEXT }) {
        try {
          const iterationId = iterationOf({ pr, repo, sha })
          const body = { state: STATE_TO_AZ[state] ?? state, context: { name: context, genre: CHECK_GENRE }, iterationId }
          if (description) body.description = String(description).slice(0, 140)
          if (targetUrl) body.targetUrl = targetUrl
          invoke({ resource: 'pullRequestStatuses', repo, route: { pullRequestId: pr }, method: 'POST', body })
          return { context, sha, state, published: true, error: null }
        } catch (e) {
          return { context, sha, state, published: false, error: e.message }
        }
      },
      writePrLabel({ pr, repo, label, add }) {
        try {
          if (readLabels({ pr, repo }).includes(label) === add) return { confirmed: true, error: null }
          if (add) invoke({ resource: 'pullRequestLabels', repo, route: { pullRequestId: pr }, method: 'POST', body: { name: label } })
          else invoke({ resource: 'pullRequestLabels', repo, route: { pullRequestId: pr, labelIdOrName: encodeURIComponent(label) }, method: 'DELETE' })
          const confirmed = readLabels({ pr, repo }).includes(label) === add
          return { confirmed, error: confirmed ? null : `read-back: label ${label} update not confirmed` }
        } catch (e) {
          return { confirmed: false, error: e.message }
        }
      },
      setPrState({ pr, repo, label }) {
        try {
          const before = readLabels({ pr, repo })
          const removed = before.filter(l => STATE_LABELS.includes(l) && l !== label)
          for (const l of removed) invoke({ resource: 'pullRequestLabels', repo, route: { pullRequestId: pr, labelIdOrName: encodeURIComponent(l) }, method: 'DELETE' })
          if (!before.includes(label)) invoke({ resource: 'pullRequestLabels', repo, route: { pullRequestId: pr }, method: 'POST', body: { name: label } })
          const after = readLabels({ pr, repo })
          const confirmed = after.includes(label) && !after.some(l => STATE_LABELS.includes(l) && l !== label)
          return { applied: label, removed, confirmed, error: confirmed ? null : `read-back: labels are ${JSON.stringify(after)}` }
        } catch (e) {
          return { applied: label, removed: [], confirmed: false, error: e.message }
        }
      },
      // Exactly one `<family>:<value>` label of that family, like setPrState — off-cycle fix for
      // PR #516: the review is the only writer of these tags.
      setClassification({ pr, repo, family, value }) {
        const values = CLASSIFICATION_FAMILIES[family]
        if (!values) throw new HostError('invalid-input', { message: `setClassification: unknown family ${JSON.stringify(family)} (expected ${Object.keys(CLASSIFICATION_FAMILIES).join(' | ')})`, method: 'setClassification' })
        if (!values.includes(value)) throw new HostError('invalid-input', { message: `setClassification: ${family} has no value ${JSON.stringify(value)} (expected ${values.join(' | ')})`, method: 'setClassification' })
        const label = `${family}:${value}`
        try {
          const before = readLabels({ pr, repo })
          const removed = before.filter(l => l.startsWith(`${family}:`) && l !== label)
          for (const l of removed) invoke({ resource: 'pullRequestLabels', repo, route: { pullRequestId: pr, labelIdOrName: encodeURIComponent(l) }, method: 'DELETE' })
          if (!before.includes(label)) invoke({ resource: 'pullRequestLabels', repo, route: { pullRequestId: pr }, method: 'POST', body: { name: label } })
          const after = readLabels({ pr, repo })
          const confirmed = after.includes(label) && !after.some(l => l.startsWith(`${family}:`) && l !== label)
          return { applied: label, removed, confirmed, error: confirmed ? null : `read-back: labels are ${JSON.stringify(after)}` }
        } catch (e) {
          return { applied: label, removed: [], confirmed: false, error: e.message }
        }
      },
      // Remote branch deletion through the service (not `git push --delete`, which runs the local pre-push gate).
      deleteBranch({ branch, repo }) {
        assertBranchName(branch)
        const { project, repository } = splitRepo(repo)
        if (!project || !repository) throw new HostError('unsupported', { message: `azure-devops: repo must be <project>/<repository>, got ${JSON.stringify(repo)}`, method: 'deleteBranch' })
        const scope = ['--project', project, '--repository', repository]
        const refs = azJson(['repos', 'ref', 'list', ...scope, '--filter', `heads/${branch}`], 'repos ref list')
        const ref = (Array.isArray(refs) ? refs : []).find(r => r?.name === `refs/heads/${branch}`)
        if (!ref?.objectId) return { deleted: false, gone: true }
        const res = azJson(['repos', 'ref', 'delete', ...scope, '--name', `heads/${branch}`, '--object-id', ref.objectId], 'repos ref delete')
        const failed = (Array.isArray(res) ? res : [res]).find(r => r && r.success === false)
        if (failed) throw new HostError('failed', { message: `azure-devops: branch ${branch} not deleted: ${failed.updateStatus ?? 'success:false'}`, method: 'deleteBranch' })
        return { deleted: true }
      },
      merge({ pr, repo, strategy = 'squash', message = '', headSha }) {
        if (!['squash', 'merge'].includes(strategy)) throw new HostError('unsupported', { message: `azure-devops: merge strategy ${JSON.stringify(strategy)} is not supported (squash | merge)`, method: 'merge' })
        if (headSha !== undefined) {
          if (!(typeof headSha === 'string' && SHA_RE.test(headSha))) throw new HostError('invalid-input', { message: `azure-devops: merge headSha is not a 40-hex sha: ${JSON.stringify(headSha)}`, method: 'merge' })
          // ONE pinned PATCH: the service refuses completion when lastMergeSourceCommit is stale.
          invoke({ resource: 'pullRequests', repo, route: { pullRequestId: pr }, method: 'PATCH', body: { status: 'completed', lastMergeSourceCommit: { commitId: headSha }, completionOptions: { squashMerge: strategy === 'squash', ...(message ? { mergeCommitMessage: String(message) } : {}) } } })
          return { merged: true, pr: Number(pr), strategy }
        }
        const args = ['repos', 'pr', 'update', '--id', String(pr), '--status', 'completed', '--squash', strategy === 'squash' ? 'true' : 'false']
        if (message) args.push('--merge-commit-message', String(message))
        azJson(args, 'repos pr update')
        return { merged: true, pr: Number(pr), strategy }
      },
    }
  },
})
