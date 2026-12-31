// github.mjs — the GitHub adapter (US-492 T-2): an EXTRACTION, not a rewrite. Every `gh` call the
// cycle scripts made before US-492 lives here with its argv unchanged — `pr-comment.mjs`'s comment
// list/post/edit, `pr-state.mjs`'s commit status + label swap, `cycle-state.mjs`'s card read,
// search, create, edit and single-comment read — plus the three interface methods the scripts had
// no call site for yet (`prHead`, `merge`, `closeAndCascade`), spelled per github-implementation.md
// and merge-and-cascade.md. CHECK_CONTEXT and STATE_LABELS stay GitHub constants, here.
//
// Transport: `gh` from PATH, or `transport.ghBin` / PAIR_GH_BIN (a test's recorder). `gh`
// authenticates itself; this file never reads a token.
import { fileURLToPath } from 'node:url'
import { defineAdapter, assertBranchName, runCli, parseJson, HostError, upsertByMarker, splitPages, splitObjectPages, CLASSIFICATION_FAMILIES, updateEpicBody, adoptionText, cardTypeOf, prLinks, resolveLinked, selectLink } from './adapter-kit.mjs'

export const CHECK_CONTEXT = 'pair-review'
export const STATE_LABELS = ['pr-state:to-be-reviewed', 'pr-state:ready-to-merge', 'pr-state:not-approved']
// GitHub caps an issue comment at 65536 characters; a longer body is refused before any write, and
// the body travels on stdin (`--input -`), never as one argv (E2BIG above 128 KiB; t9d-22).
export const MAX_COMMENT_CHARS = 65536

const ISSUE_URL_RE = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)$/
const COMMENT_URL_RE = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:pull|issues)\/(\d+)#issuecomment-(\d+)$/
const SHA_RE = /^[0-9a-f]{40}$/
const REVIEW_CONTEXTS = new Set([CHECK_CONTEXT, 'pair-explicit-approval'])
const apiRepo = repo => (repo ? `repos/${repo}` : 'repos/{owner}/{repo}')

export default defineAdapter({
  id: 'github',
  aliases: ['github-projects', 'github-enterprise'],
  hostsCode: true,
  binaries: ['gh'],
  create(transport = {}) {
    const bin = transport.ghBin || process.env.PAIR_GH_BIN || 'gh'
    // A failed mutation may already have reached GitHub. Only replay commands with no write effect.
    const readOnly = args => {
      if (['issue', 'pr', 'repo', 'project'].includes(args[0]))
        return ['view', 'list', 'status'].includes(args[1])
      if (
        args[0] !== 'api' ||
        args.includes('--input')
      )
        return false
      for (const flag of ['--method', '-X']) {
        const index = args.indexOf(flag)
        if (index !== -1 && args[index + 1] !== 'GET') return false
      }
      if (args[1] === 'graphql')
        return (
          args.some((arg, i) => args[i - 1] === '-f' && /^query=/.test(arg)) &&
          !args.some((arg, i) => args[i - 1] === '-f' && /^query=mutation/.test(arg))
        )
      return !args.some(arg => ['-f', '-F', '--field', '--raw-field'].includes(arg))
    }
    // One best-effort read, never a recursive quota probe or an extra retry loop.
    const probeQuota = () => {
      try {
        const out = runCli({ bin, args: ['api', 'rate_limit'], label: 'gh', operation: 'gh:api:read' })
        const { resources } = JSON.parse(out)
        const now = (transport.now ?? Date.now)()
        const spent = Object.values(resources ?? {}).filter(bucket =>
          bucket?.remaining === 0 && bucket.limit !== 0 && Number.isSafeInteger(bucket.reset) &&
          bucket.reset * 1000 > now && bucket.reset * 1000 <= 8.64e15)
        if (spent.length) return Math.max(...spent.map(bucket => bucket.reset * 1000))
      } catch (error) {
        if (error.kind === 'quota') return error.resetAt
      }
    }
    const gh = (args, { input } = {}) =>
      runCli({ bin, args, input, label: 'gh', operation: `gh:${args[0]}:${readOnly(args) ? 'read' : 'write'}`, replaySafe: readOnly(args), probeQuota, quota: transport.quota, now: transport.now, sleep: transport.sleep })
    const withRepo = (args, repo) => (repo ? [...args, '--repo', repo] : args)
    // A write that needs an explicit `--repo` never sends an empty one: the given slug, else the
    // current checkout's (`gh repo view`), else a typed refusal BEFORE the write.
    const SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
    const resolveRepo = repo => {
      if (repo !== undefined && repo !== null && repo !== '') {
        if (!SLUG_RE.test(String(repo))) throw new HostError('invalid-input', { message: `github: --repo must be owner/name, got ${JSON.stringify(repo)}` })
        return String(repo)
      }
      let out = ''
      try {
        out = gh(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']).trim()
      } catch (error) {
        if (error?.kind === 'transient-exhausted' || error?.kind === 'quota') throw error
        out = ''
      }
      if (!SLUG_RE.test(out)) throw new HostError('invalid-input', { message: 'github: repo unresolved — no --repo given and `gh repo view` could not resolve one; nothing was written (pass --repo owner/name)' })
      return out
    }
    const pullEndpoint = (repo, pr) => {
      if (!Number.isSafeInteger(pr) || pr < 1) throw new Error('Expected a positive PR number')
      return `${apiRepo(resolveRepo(repo))}/pulls/${pr}`
    }
    const readTargetSha = (root, branch) => {
      const base = parseJson(gh(['api', `${root}/branches/${branch}`]), { command: 'gh api branch' })
      if (!SHA_RE.test(base?.commit?.sha)) throw new Error('target branch unreadable')
      return base.commit.sha
    }
    const readPrBody = ({ pr, repo }) => {
      const slug = resolveRepo(repo)
      const row = parseJson(gh(['api', pullEndpoint(slug, pr)]), { command: 'gh api pull' })
      if (!SHA_RE.test(row?.head?.sha) || (row.body !== null && typeof row.body !== 'string')
        || typeof row.base?.ref !== 'string' || !row.base.ref
        || typeof row.base.repo?.html_url !== 'string') throw new Error('PR body or comparison unreadable')
      const base = readTargetSha(apiRepo(slug), encodeURIComponent(row.base.ref))
      return { body: row.body ?? '', base, head: row.head.sha, source: `${row.base.repo.html_url}/blob` }
    }
    const adoption = () => transport.wayOfWorking ?? adoptionText(process.cwd())
    const storyLabel = () => transport.storyLabel ?? /`story-label`\s*:\s*`([^`]+)`/.exec(adoption())?.[1] ?? null
    const restType = (issue, label) => cardTypeOf({ nativeType: issue.type?.name, labels: issue.labels, body: issue.body, storyLabel: label })
    const restCard = (issue, includeType, label) => ({
      title: issue.title,
      body: issue.body,
      labels: issue.labels,
      state: issue.state,
      stateReason: issue.state_reason?.toUpperCase(),
      closedAt: issue.closed_at,
      createdAt: issue.created_at,
      assignees: issue.assignees,
      ...(includeType && { cardType: restType(issue, label) }),
    })
    // The adopted board, never guessed from prose: `pm-project` (full title or number) among the owner's
    // projects; absent, the one open project linked to the repository; otherwise a typed gap.
    const LINKED_QUERY = 'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){projectsV2(first:20){nodes{id title number closed}}}}'
    const findBoard = slug => {
      const [owner, name] = slug.split('/')
      const declared = /`pm-project`\s*:\s*`([^`]+)`/.exec(adoption())?.[1]?.trim()
      if (declared) {
        const projects = parseJson(gh(['project', 'list', '--owner', owner, '--limit', '1000', '--format', 'json']), { command: 'gh project list' })?.projects ?? []
        const hits = projects.filter(p => p?.title === declared || [String(p?.number), `#${p?.number}`].includes(declared))
        return hits.length === 1 && hits[0].id ? { id: hits[0].id, title: hits[0].title } : { gap: 'board-unresolved', error: `pm-project ${JSON.stringify(declared)} matched ${hits.length} projects of ${owner}` }
      }
      const q = parseJson(gh(['api', 'graphql', '-f', `query=${LINKED_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`]), { command: 'gh api graphql projects' })
      const linked = (q?.data?.repository?.projectsV2?.nodes ?? []).filter(p => p?.id && !p.closed)
      return linked.length === 1 ? { id: linked[0].id, title: linked[0].title } : { gap: 'board-unconfigured', error: `no \`pm-project\` in way-of-working.md and ${slug} links ${linked.length} open projects` }
    }
    const boards = new Map()
    const resolveBoard = repo => {
      const slug = resolveRepo(repo)
      if (!boards.has(slug)) boards.set(slug, findBoard(slug))
      return boards.get(slug)
    }
    const pulls = new Map()
    const linkedRows = repo => {
      // One listing per repository per adapter instance: an audit asks for every card.
      const key = apiRepo(repo)
      if (!pulls.has(key)) pulls.set(key, listPages(`${key}/pulls?state=all`))
      // Same-repository PRs only (Maintainer Decision): a fork's PR never moves or closes a card.
      const sameRepo = pr => Boolean(pr.head?.repo?.full_name) && pr.head.repo.full_name === pr.base?.repo?.full_name
      const state = pr => (pr.merged_at ? 'merged' : pr.state === 'open' ? 'open' : pr.state === 'closed' ? 'closed-unmerged' : 'unknown')
      return pulls.get(key).filter(sameRepo).map(pr => ({ number: pr.number, links: prLinks({ body: pr.body, branch: pr.head?.ref }), state: state(pr) }))
    }

    const listComments = ({ pr, repo }) => {
      const out = gh(['api', '--paginate', `${apiRepo(repo)}/issues/${pr}/comments`])
      let pages
      try {
        pages = splitPages(out)
      } catch (e) {
        throw new HostError('invalid-json', { message: e.message, command: 'gh api --paginate' })
      }
      // The author as the host reports it (US-647) — the CREATOR — and the timestamps that prove the body was never edited since.
      return pages.flat().map(c => ({ id: c.id, body: String(c.body ?? ''), url: c.html_url, authorLogin: c.user?.login, authorIsUser: c.user?.type === 'User', authorAssociation: c.author_association, performedViaApp: Boolean(c.performed_via_github_app), createdAt: c.created_at, updatedAt: c.updated_at }))
    }
    const readCheck = ({ sha, repo, context = CHECK_CONTEXT }) => {
      const combined = JSON.parse(gh(['api', `${apiRepo(repo)}/commits/${sha}/status`]))
      const own = (combined.statuses ?? []).filter(s => s.context === context)
      if (own.length) return String(own[own.length - 1].state)
      return null
    }
    // A required check may be published as a CHECK RUN (a workflow job) rather than a commit status:
    // `conclusion` is its verdict (`success`, `failure`, …); a run still in flight has none and reads
    // `pending`. The most recent run of that name wins. No run either ⇒ null.
    const readCheckRun = ({ sha, repo, context }) => {
      const out = JSON.parse(gh(['api', `${apiRepo(repo)}/commits/${sha}/check-runs?check_name=${encodeURIComponent(context)}`]))
      const runs = (out.check_runs ?? []).filter(r => r.name === context).sort((a, b) => String(a.started_at ?? '').localeCompare(String(b.started_at ?? '')))
      if (!runs.length) return null
      const last = runs[runs.length - 1]
      return last.status === 'completed' ? String(last.conclusion ?? 'pending') : 'pending'
    }
    // AL: EVERY CI check on the head (check runs AND commit statuses), as `{ name, conclusion }` with the conclusion folded to
    // success | failure | pending. The most recent run of a name wins; neutral/skipped count as success; a run still in flight,
    // or any status/conclusion this map does not know, is NOT green (cancelled, timed_out, action_required… ⇒ failure).
    const readCiChecks = ({ sha, repo, requireSuccess = false, excludedRuns = new Set() }) => {
      const byName = new Map()
      // `--paginate`: more than one page of runs/statuses must not hide a failing check on a later page.
      const pagesOf = path => {
        try {
          return splitObjectPages(gh(['api', '--paginate', path]))
        } catch (e) {
          if (e.kind === 'quota') throw e
          throw new HostError('invalid-json', { message: e.message, command: 'gh api --paginate' })
        }
      }
      const runs = pagesOf(`${apiRepo(repo)}/commits/${sha}/check-runs?per_page=100`).flatMap(page => page.check_runs ?? [])
      for (const r of [...runs].filter(r => !excludedRuns.has(String(r.html_url ?? r.details_url ?? '').match(/\/actions\/runs\/(\d+)/)?.[1])).sort((a, b) => String(a.started_at ?? '').localeCompare(String(b.started_at ?? '')))) {
        const success = r.conclusion === 'success' || (!requireSuccess && ['neutral', 'skipped'].includes(r.conclusion))
        const conclusion = r.status !== 'completed' ? 'pending' : success ? 'success' : 'failure'
        const name = String(r.name)
        const appId = r.app?.id
        const key = requireSuccess ? JSON.stringify(['run', name, appId]) : name
        byName.set(key, { name, ...(requireSuccess && { appId }), conclusion, url: r.html_url ?? r.details_url ?? null })
      }
      const statuses = pagesOf(`${apiRepo(repo)}/commits/${sha}/status?per_page=100`).flatMap(page => page.statuses ?? [])
      for (const st of statuses) {
        const name = String(st.context)
        const conclusion = st.state === 'success' ? 'success' : st.state === 'pending' ? 'pending' : 'failure'
        const key = requireSuccess ? JSON.stringify(['status', name]) : name
        const run = byName.get(key)
        if (!run)
          byName.set(key, { name, conclusion, url: st.target_url ?? null })
      }
      // #691: the url travels with the conclusion, so a remote failure can be reported where it can be read.
      return [...byName.values()]
    }
    const requirement = (context, publisher) => {
      if (typeof context !== 'string' || !context.trim()
        || (publisher != null && publisher !== -1 && !(Number.isSafeInteger(publisher) && publisher > 0)))
        throw new Error('Required CI contexts unreadable')
      return { name: context, appId: publisher > 0 ? publisher : undefined }
    }
    const classicRequirements = branchEndpoint => {
      let raw
      try {
        raw = gh(['api', `${branchEndpoint}/protection/required_status_checks`])
      } catch (error) {
        if (/HTTP 404\b/i.test(String(error.detail))) {
          // An opaque 404 can conceal missing access. GitHub's explicit absence or branch metadata confirms it.
          if (/Branch not protected|Required status checks not enabled/i.test(String(error.detail))) return []
          const branch = parseJson(gh(['api', branchEndpoint]), { command: 'gh api branch' })
          if (branch?.protected === false) return []
        }
        throw error
      }
      const { contexts, checks } = parseJson(raw, { command: 'gh api required_status_checks' }) ?? {}
      if ((contexts === undefined && checks === undefined)
        || (contexts !== undefined && !Array.isArray(contexts))
        || (checks !== undefined && !Array.isArray(checks)))
        throw new Error('Required CI contexts unreadable')
      const sourced = (checks ?? []).map(check => requirement(check?.context, check?.app_id))
      return sourced.concat((contexts ?? []).filter(name => !sourced.some(check => check.name === name)).map(name => requirement(name)))
    }
    const workflowCi = ({ sha, base, repo }) => {
      if (typeof base !== 'string' || !base) throw new Error('PR base branch unreadable')
      const branch = encodeURIComponent(base)
      const root = apiRepo(repo)
      const classic = classicRequirements(`${root}/branches/${branch}`)
      const rules = listPages(`${root}/rules/branches/${branch}`).filter(rule => rule.type === 'required_status_checks')
      const requirements = classic.concat(rules.flatMap(rule => {
        if (!Array.isArray(rule.parameters?.required_status_checks)) throw new Error('Required ruleset CI contexts unreadable')
        return rule.parameters.required_status_checks.map(check => requirement(check?.context, check?.integration_id))
      }))
      const excludedRuns = requirements.length ? new Set() : new Set(
        splitObjectPages(gh(['api', '--paginate', `${root}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`]))
          .flatMap(page => page.workflow_runs ?? [])
          .filter(run => run.path === '.github/workflows/pair-board-sync.yml')
          .map(run => String(run.id)),
      )
      const reported = readCiChecks({ sha, repo, requireSuccess: true, excludedRuns })
      const required = requirements.length
        ? requirements.filter(row => !REVIEW_CONTEXTS.has(row.name))
        : reported.filter(row => !row.name.startsWith('pair-'))
      const results = required.map(({ name, appId }) => {
        const matching = reported.filter(row => row.name === name && (appId === undefined || row.appId === appId))
        if (matching.some(row => row.conclusion === 'failure')) return 'red'
        return matching.length && matching.every(row => row.conclusion === 'success') ? 'green' : 'pending'
      })
      return results.includes('red') ? 'red' : results.length && results.every(result => result === 'green') ? 'green' : 'pending'
    }

    const readLabels = ({ pr, repo }) => {
      const number = /^\d+$/.test(String(pr)) ? pr : parseJson(gh(withRepo(['pr', 'view', String(pr), '--json', 'number'], repo)), { command: 'gh pr view' })?.number
      if (!/^\d+$/.test(String(number))) throw new HostError('invalid-output', { message: `gh pr view ${JSON.stringify(pr)}: PR number missing` })
      return JSON.parse(gh(['api', `${apiRepo(repo)}/issues/${number}/labels`])).map(l => String(l.name))
    }
    // True only on a host-confirmed merge (`mergedAt` set): closed-unmerged and unreadable are false / thrown.
    const isMerged = ({ pr, repo }) => {
      return Boolean(parseJson(gh(withRepo(['pr', 'view', String(pr)], repo).concat(['--json', 'mergedAt'])), { command: 'gh pr view' })?.mergedAt)
    }
    const mergedSafe = a => {
      try {
        return isMerged(a)
      } catch (error) {
        if (error?.kind === 'transient-exhausted' || error?.kind === 'quota') throw error
        return false // unreadable PR: the open-PR write path decides, as before
      }
    }
    // Post-merge cleanup: every premerge state label removed, foreign labels untouched, then READ BACK absence.
    const clearPrState = ({ pr, repo }) => {
      try {
        const removed = readLabels({ pr, repo }).filter(l => STATE_LABELS.includes(l))
        for (const l of removed) gh(['api', '-X', 'DELETE', `${apiRepo(repo)}/issues/${pr}/labels/${encodeURIComponent(l)}`])
        const after = readLabels({ pr, repo })
        const confirmed = !after.some(l => STATE_LABELS.includes(l))
        return { applied: null, removed, confirmed, error: confirmed ? null : `read-back: labels are ${JSON.stringify(after)}` }
      } catch (e) {
        return { applied: null, removed: [], confirmed: false, error: e.message }
      }
    }
    const closeIssue = (id, repo) => gh(withRepo(['issue', 'close', String(id), '--reason', 'completed'], repo))
    const subIssues = (id, repo) => parseJson(gh(['api', `${apiRepo(repo)}/issues/${id}/sub_issues`]), { command: 'gh api sub_issues' })
    // The parent of an issue through the REST sub-issues API. A 404 means "no parent"; any other
    // failure stops the cascade and is reported (never guessed into "no parent").
    const readParent = (id, repo) => {
      try {
        return parseJson(gh(['api', `${apiRepo(repo)}/issues/${id}/parent`]), { command: 'gh api parent' })
      } catch (e) {
        if (e.kind === 'failed' && /\b404\b|Not Found/i.test(e.detail)) return null
        throw e
      }
    }
    const parentOf = (id, repo) => {
      const parent = readParent(id, repo)
      return Number.isInteger(parent?.number) ? parent.number : null
    }

    // Marker-keyed upsert on ONE issue-or-PR thread (GitHub serves both from `issues/<n>/comments`).
    const upsertOnIssue = ({ number, marker, body, repo }) =>
      upsertByMarker({
        marker,
        body,
        max: MAX_COMMENT_CHARS,
        list: () => listComments({ pr: number, repo }),
        update: (hit, full) => {
          const res = JSON.parse(gh(['api', '-X', 'PATCH', `${apiRepo(repo)}/issues/comments/${hit.id}`, '--input', '-'], { input: JSON.stringify({ body: full }) }))
          return { id: res.id, url: res.html_url }
        },
        create: full => {
          const res = JSON.parse(gh(['api', '-X', 'POST', `${apiRepo(repo)}/issues/${number}/comments`, '--input', '-'], { input: JSON.stringify({ body: full }) }))
          return { id: res.id, url: res.html_url }
        },
      })
    // A listing is read one bounded page at a time (never `--paginate` into one buffer).
    const listPages = path => {
      const rows = []
      for (let page = 1; ; page++) {
        const batch = parseJson(gh(['api', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`]), { command: 'gh api' })
        if (!Array.isArray(batch)) throw new HostError('invalid-output', { message: 'gh api: listing page is not an array', command: 'gh api' })
        rows.push(...batch)
        if (batch.length < 100) return rows
      }
    }
    const issueRelations = (id, relation, repo) => {
      const rows = listPages(`${apiRepo(repo)}/issues/${id}/${relation}?sort=created`)
      if (rows.length === 0) return []
      const bound = resolveRepo(repo).toLowerCase()
      return rows.map(issue => {
        const slug = /\/repos\/([^/]+\/[^/]+)$/.exec(issue?.repository_url ?? '')?.[1]
        if (!slug || !Number.isInteger(issue.number))
          throw new HostError('invalid-output', { message: `gh api ${relation}: missing issue number or repository` })
        return { id: String(issue.number), state: issue.state, closed: issue.state === 'closed', foreign: slug.toLowerCase() === bound ? null : `${slug}#${issue.number}` }
      })
    }
    const BOARD_QUERY = 'query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){id projectItems(first:100){nodes{id fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}} project{id title fields(first:30){nodes{... on ProjectV2SingleSelectField{id name options{id name}}}}}}}}}}'
    const BOARD_MUTATION = 'mutation($project:ID!,$item:ID!,$field:ID!,$option:String!){updateProjectV2ItemFieldValue(input:{projectId:$project,itemId:$item,fieldId:$field,value:{singleSelectOptionId:$option}}){projectV2Item{id fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}'
    const boardIssue = (id, slug) => {
      const [owner, name] = slug.split('/')
      return parseJson(gh(['api', 'graphql', '-f', `query=${BOARD_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `n=${Number(id)}`]), { command: 'gh api graphql board' })?.data?.repository?.issue
    }
    const boardItems = (issue, board) => (issue?.projectItems?.nodes ?? []).filter(item => item?.project?.id === board.id)
    const boardStatuses = (issue, board) => boardItems(issue, board).map(item => ({ status: item.fieldValueByName }))

    const groupBoardItems = ({ ids, repo }) => {
      // GraphQL issue numbers are positive 32-bit integers. Leave other refs to the single-card path.
      const numbers = ids.filter(id => /^\d+$/.test(id) && Number(id) > 0 && Number(id) <= 2147483647)
      if (!numbers.length) return
      const slug = resolveRepo(repo)
      const board = resolveBoard(slug)
      if (board.gap) return new Map(numbers.map(id => [id, board]))
      const [owner, name] = slug.split('/')
      const issues = numbers.map((id, i) => `card${i}:issue(number:${Number(id)}){projectItems(first:100){nodes{fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}} project{id}}}}`)
      const query = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${issues.join(' ')}}}`
      const result = parseJson(gh(['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`]), { command: 'gh api graphql group board' })
      const repository = result?.data?.repository
      if (!repository || result.errors?.length) return
      const items = new Map()
      numbers.forEach((id, i) => {
        const issue = repository[`card${i}`]
        if (issue === null || Array.isArray(issue?.projectItems?.nodes)) items.set(id, boardStatuses(issue, board))
      })
      return items
    }

    return {
      probeQuota,
      checkContext: CHECK_CONTEXT,
      stateLabels: STATE_LABELS,
      errorPrefix: 'gh',

      // ── card side (pm-tool) ──
      // No `fields`: the raw body exactly as `gh … -q .body` prints it (the card-hash input).
      // `fields`: the parsed `--json <fields>` object.
      readCard(id, { repo, fields } = {}) {
        const base = withRepo(['issue', 'view', String(id)], repo)
        if (!fields) {
          try {
            return { body: gh([...base, '--json', 'body', '-q', '.body']) }
          } catch (e) {
            e.command = `gh issue view ${id}`
            throw e
          }
        }
        if (fields.includes('cardType')) {
          const number = /^#?(\d+)$/.exec(String(id))?.[1]
          if (!number) throw new HostError('invalid-input', { message: 'GitHub issue number required to read its type' })
          const issue = parseJson(gh(['api', `${apiRepo(repo)}/issues/${number}`]), { command: 'gh api issue' })
          if (!Number.isInteger(issue?.number) || issue.pull_request)
            throw new HostError('invalid-output', { message: `gh api issue: ${id} is not an issue` })
          const card = restCard(issue, true, storyLabel())
          return Object.fromEntries(fields.map(field => [field, card[field]]))
        }
        return parseJson(gh([...base, '--json', fields.join(',')]), { command: 'gh issue view' })
      },
      assignCard({ id, repo, assign = 'me', login: explicit }) {
        if (explicit === undefined && assign === 'none') return { status: 'unchanged' }
        try {
          const number = /^#?(\d+)$/.exec(String(id))?.[1]
          if (!number) throw new Error('Assignment needs a GitHub issue number')
          const slug = resolveRepo(repo)
          const readOwners = () => {
            const assignees = this.readCard(number, { repo: slug, fields: ['assignees'] })?.assignees
            if (!Array.isArray(assignees) || assignees.some(owner => typeof owner?.login !== 'string' || !owner.login))
              throw new Error(`Could not read assignees on #${number}`)
            return assignees.map(owner => owner.login)
          }
          const implicit = explicit === undefined && assign === 'me'
          const clear = explicit === undefined && assign === 'unassign'
          const login = explicit !== undefined ? explicit : clear ? null : implicit || assign === '@me' ? this.resolveUser() : assign
          if (!clear && (typeof login !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*(?:\[bot\])?$/.test(login)))
            throw new Error(`Invalid assignee login ${JSON.stringify(login)}`)
          const isTarget = owner => login !== null && owner.toLowerCase() === login.toLowerCase()
          const before = readOwners()
          if (implicit && before.length)
            return before.some(isTarget) ? { status: 'unchanged' } : { status: 'held', owners: before }
          if (clear ? before.length === 0 : before.length === 1 && isTarget(before[0]))
            return { status: 'unchanged' }
          const issue = `repos/${slug}/issues/${number}`
          if (!clear && !implicit) gh(['api', `${issue}/assignees/${encodeURIComponent(login)}`])

          const write = (method, path, body) => gh(['api', '-X', method, path, '--input', '-'], { input: JSON.stringify(body) })
          const assignees = clear ? [] : [login]
          // Claim additively so a concurrent owner can be seen on the read-back.
          if (implicit) write('POST', `${issue}/assignees`, { assignees })
          else write('PATCH', issue, { assignees })
          let after = readOwners()
          while (implicit && after.some(owner => !isTarget(owner))) {
            const owners = after.filter(owner => !isTarget(owner))
            if (!after.some(isTarget)) return { status: 'held', owners }
            try {
              // GitHub's assignee list is not claim order. The earliest current assignment wins,
              // including when another claimant posts after the first one has confirmed ownership.
              const latest = new Map()
              const events = listPages(`${issue}/events`).filter(event => event?.event === 'assigned')
              for (const event of events.sort((a, b) => a.id - b.id))
                latest.set(event.assignee?.login?.toLowerCase(), event)
              const claims = after.map(owner => latest.get(owner.toLowerCase()))
              if (claims.some(event => !Number.isSafeInteger(event?.id)))
                throw new Error(`Could not determine assignment order on #${number}`)
              const [first] = claims.sort((a, b) => a.id - b.id)
              // A later deliberate assignment by someone else takes precedence over auto-claims.
              const manual = claims.find(event => !isTarget(event.assignee.login)
                && event.assigner?.login?.toLowerCase() !== event.assignee.login.toLowerCase())
              const won = manual === undefined && isTarget(first.assignee.login)
              const release = won ? owners : assignees
              write('DELETE', `${issue}/assignees`, { assignees: release })
              after = readOwners()
              if (!won) {
                if (after.some(isTarget)) throw new Error(`Could not confirm release of ${login}`)
                return { status: 'held', owners: after }
              }
              // A new claimant can arrive during cleanup. Resolve the new set before admitting work.
              if (!after.some(isTarget) || owners.every(owner => after.includes(owner)))
                throw new Error(`Could not confirm sole ownership on #${number}`)
            } catch (error) {
              return { status: 'held', owners, reason: error.message }
            }
          }
          if (clear ? after.length !== 0 : after.length !== 1 || !isTarget(after[0]))
            throw new Error(`Could not confirm assignment on #${number}. Current owners are ${after.join(', ') || 'none'}.`)
          const previous = before.filter(owner => !isTarget(owner))
          if (!clear && previous.length)
            write('POST', `${issue}/comments`, { body: `Reassigned to ${login} from ${previous.join(', ')}.` })
          return { status: 'assigned' }
        } catch (error) {
          return { status: 'warning', reason: error.message }
        }
      },
      // Board facts (cardState) come from the adopted project only; an unresolved board holds no item.
      // The user's repository role (`admin`, `maintain`, `write`, …) as the server reports it now; null when
      // unreadable — the board workflow's authorization (#642 Maintainer Decision) treats null as deny.
      readPermission({ repo, user }) {
        try {
          const p = parseJson(gh(['api', `repos/${resolveRepo(repo)}/collaborators/${user}/permission`, '--method', 'GET']), { command: 'gh api permission' })
          return p?.role_name ?? p?.permission ?? null
        } catch (error) {
          if (error?.kind === 'transient-exhausted' || error?.kind === 'quota') throw error
          return null
        }
      },
      // A resolution error propagates (a transient failure is never "not a member").
      boardItems({ id, repo }) {
        const slug = resolveRepo(repo)
        const board = resolveBoard(slug)
        return board.gap ? board : boardStatuses(boardIssue(id, slug), board)
      },
      groupBoardItems,
      findCards({ repo, search }) {
        const rows = parseJson(gh(['issue', 'list', '--repo', resolveRepo(repo), '--search', search, '--json', 'number,url,title,body']), { command: 'gh issue list' })
        return Array.isArray(rows) ? rows : []
      },
      childCards({ id, repo }) {
        return issueRelations(id, 'sub_issues', repo).flatMap(({ id, closed, foreign }) => {
          if (closed && foreign) return []
          if (foreign) throw new HostError('invalid-input', { message: `card-out-of-scope: ${foreign}` })
          return [{ id, closed }]
        })
      },
      parentCard({ id, repo }) {
        const slug = resolveRepo(repo)
        const parent = readParent(id, slug)
        if (parent === null) return null
        const parentRepo = /\/repos\/([^/]+\/[^/]+)$/.exec(parent?.repository_url ?? '')?.[1]
        if (!Number.isInteger(parent?.number) || !parentRepo)
          throw new HostError('invalid-output', { message: 'gh api parent: missing issue number or repository' })
        if (parentRepo.toLowerCase() !== slug.toLowerCase())
          throw new HostError('invalid-input', { message: `card-out-of-scope: ${parentRepo}#${parent.number}` })
        return { id: String(parent.number), type: restType(parent, storyLabel()) }
      },
      blockedBy({ id, repo, withState }) {
        return issueRelations(id, 'dependencies/blocked_by', repo).map(card => withState ? { id: card.foreign ?? card.id, state: card.state } : card.foreign ?? card.id)
      },
      listCards({ repo, labels, factoryFacts }) {
        const label = storyLabel()
        const includeType = factoryFacts?.includes('type')
        const rows = labels
          ? labels.flatMap(name => listPages(`${apiRepo(repo)}/issues?state=open&labels=${encodeURIComponent(name)}`))
          : listPages(`${apiRepo(repo)}/issues?state=all`)
        return rows
          .filter(issue => !issue.pull_request && (labels || includeType || /^## Story Statement\s*$/m.test(String(issue.body ?? '')) || (label && issue.labels?.some(item => item.name === label))))
          .map(issue => ({ id: String(issue.number), ...(factoryFacts !== undefined && { card: restCard(issue, includeType, label) }) }))
      },
      linkedPr({ id, repo }) {
        return resolveLinked(linkedRows(repo), id)
      },
      workflowPr({ id, repo }) {
        const rows = linkedRows(repo)
        const link = resolveLinked(rows, id)
        if (link?.gap) throw new Error(`ambiguous link for card ${id}: PRs ${link.prs.map(n => '#' + n).join(', ')}`)
        const matching = rows.filter(row => selectLink(row.links)?.id === String(id))
        // An active delivery takes precedence. A single merged PR still supports closure recovery.
        const open = matching.filter(row => row.state === 'open')
        const hits = open.length > 0 ? open : matching.filter(row => row.state === 'merged')
        if (hits.length !== 1) throw new Error(`expected one PR for card ${id}; found ${hits.length}${hits.length ? ': ' + hits.map(row => '#' + row.number).join(', ') : ''}`)
        return hits[0].number
      },
      workflowActor() {
        const actor = parseJson(gh(['api', 'user']), { command: 'gh api user' })
        return { login: actor.login, human: actor.type === 'User' }
      },
      workflowPrDetails({ pr, repo }) {
        const row = parseJson(gh(['api', `${apiRepo(repo)}/pulls/${Number(pr)}`]), { command: 'gh api pull' })
        if (!SHA_RE.test(row?.head?.sha) || !row?.user?.login || !row?.head?.ref) throw new Error('PR identity unreadable')
        return { pr: row.number, head: row.head.sha, author: row.user.login, branch: row.head.ref, base: row.base?.ref, baseSha: row.base?.sha, headRepository: row.head?.repo?.full_name, baseRepository: row.base?.repo?.full_name, ...(row.head?.repo?.clone_url && { headRepositoryUrl: row.head.repo.clone_url }), ...(row.base?.repo?.clone_url && { baseRepositoryUrl: row.base.repo.clone_url }), merged: row.merged === true, mergeCommit: row.merge_commit_sha, draft: row.draft === true }
      },
      // #953: positive evidence for the narrow advisory waiver. A protected,
      // unreadable, changed or unsupported target is never called unprotected.
      workflowReviewPolicy({ pr, expectedHead, repo }) {
        const root = apiRepo(repo)
        const readPull = () => parseJson(gh(['api', `${root}/pulls/${Number(pr)}`]), { command: 'gh api pull' })
        const row = readPull()
        if (row?.number !== pr || row?.head?.sha !== expectedHead || !SHA_RE.test(row?.base?.sha ?? '') || !row?.base?.ref)
          throw new Error('PR identity moved or unreadable')
        const target = { pr, head: expectedHead, base: row.base.ref, baseSha: row.base.sha }
        const branch = encodeURIComponent(target.base)
        const readBranch = () => parseJson(gh(['api', `${root}/branches/${branch}`]), { command: 'gh api branch' })
        const before = readBranch()
        if (before?.commit?.sha !== target.baseSha || before?.protected !== false) return { ...target, policy: 'unknown' }
        if (listPages(`${root}/rules/branches/${branch}`).length !== 0) return { ...target, policy: 'protected' }
        try {
          // A positive protection response (even empty) is not clearance.
          gh(['api', `${root}/branches/${branch}/protection`])
          return { ...target, policy: 'protected' }
        } catch (error) {
          // A generic 404 can conceal insufficient permission: only GitHub's
          // explicit absence response, with branch metadata and rules, qualifies.
          if (!/HTTP 404\b/i.test(String(error.detail)) || !/Branch not protected/i.test(String(error.detail))) return { ...target, policy: 'unknown' }
        }
        const after = readPull(), currentBranch = readBranch()
        if (after?.number !== pr || after?.head?.sha !== expectedHead || after?.base?.sha !== target.baseSha || after?.base?.ref !== target.base
          || currentBranch?.commit?.sha !== target.baseSha || currentBranch?.protected !== false)
          throw new Error('PR head or base moved')
        return { ...target, policy: 'unprotected' }
      },
      readPrBody,
      workflowRepositoryMatches({ url, repository }) {
        const match = /^(?:https?:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url)
        return match?.[1].toLowerCase() === repository.toLowerCase()
      },
      workflowBaseUpdate({ pr, expectedHead, repo, details = false }) {
        const root = apiRepo(repo)
        const readPull = () => parseJson(gh(['api', `${root}/pulls/${Number(pr)}`]), { command: 'gh api pull' })
        const row = readPull()
        if (!SHA_RE.test(row?.head?.sha)) throw new Error('PR head unreadable')
        if (row.head.sha !== expectedHead) return { headChanged: true }
        if (!SHA_RE.test(row?.base?.sha) || typeof row?.base?.ref !== 'string' || !row.base.ref) throw new Error('PR base unreadable')
        const branch = encodeURIComponent(row.base.ref)
        const readBase = () => readTargetSha(root, branch)
        const baseSha = readBase()
        const rules = listPages(`${root}/rules/branches/${branch}`)
        const checks = rules.filter(rule => rule?.type === 'required_status_checks')
        if (checks.some(rule => typeof rule?.parameters?.strict_required_status_checks_policy !== 'boolean')) throw new Error('base update policy unreadable')
        let strict = checks.some(rule => rule.parameters.strict_required_status_checks_policy)
        try {
          const protection = parseJson(gh(['api', `${root}/branches/${branch}/protection/required_status_checks`]), { command: 'gh api branch protection' })
          if (typeof protection?.strict !== 'boolean') throw new Error('branch protection unreadable')
          strict ||= protection.strict
        } catch (error) {
          if (!/HTTP 404\b/i.test(String(error.detail)) || !/Branch not protected|Required status checks not enabled/i.test(String(error.detail))) throw error
        }
        const compare = parseJson(gh(['api', `${root}/compare/${baseSha}...${row.head.sha}`]), { command: 'gh api compare' })
        if (compare?.base_commit?.sha !== baseSha || !Number.isSafeInteger(compare?.behind_by) || compare.behind_by < 0) throw new Error('base comparison unreadable')
        const after = readPull()
        if (!SHA_RE.test(after?.head?.sha)) throw new Error('PR head unreadable')
        if (after.head.sha !== expectedHead) return { headChanged: true }
        if (after?.base?.sha !== row.base.sha || after?.base?.ref !== row.base.ref) throw new Error('PR base changed')
        if (readBase() !== baseSha) throw new Error('target branch changed')
        const status = strict && compare.behind_by > 0 ? 'required' : 'current'
        return details ? { status, baseSha } : status
      },
      workflowReviews({ pr, repo }) {
        return listPages(`${apiRepo(repo)}/pulls/${Number(pr)}/reviews`).map(row => ({
          login: row.user?.login, human: row.user?.type === 'User' && !row.performed_via_github_app, at: row.submitted_at,
          state: row.state, head: row.commit_id, body: row.body,
        }))
      },
      workflowReviewIdentity({ repo, trustedBaseSha, repoRoot }) {
        // A review must not remove its own machine-identity exclusion. The
        // state synthesizer supplies the exact host-observed base; other
        // existing workflow callers retain their existing adoption binding.
        let machineConfigured
        if (trustedBaseSha !== undefined) {
          if (!SHA_RE.test(trustedBaseSha) || typeof repoRoot !== 'string' || !repoRoot) throw new Error('review identity base unreadable')
          const policy = fileURLToPath(new URL('../../../../../.pair/knowledge/assets/pr-state.sh', import.meta.url))
          const identity = runCli({ bin: 'bash', args: ['-c', 'cd -- "$1" && source "$2" && trusted_review_identity "$3"', 'pair-review-identity', repoRoot, policy, trustedBaseSha], label: 'trusted review identity' }).trim()
          if (!['none', 'app', 'bot-user'].includes(identity)) throw new Error('review identity policy unreadable')
          machineConfigured = identity === 'bot-user'
        } else machineConfigured = /Review identity[^\n]*:\s*`?(?:bot-user|user)\b/i.test(adoption())
        // Read only the exclusion value. A successful empty listing confirms the variable is absent.
        const login = gh(['api', '--paginate', `${apiRepo(repo)}/actions/variables?per_page=100`, '--jq', '.variables[] | select(.name == "REVIEW_IDENTITY_LOGIN") | .value']).trim()
        if (!login && machineConfigured) throw new Error('REVIEW_IDENTITY_LOGIN unavailable')
        return login || null
      },
      workflowApprovalToken({ repo, head, author, comment }) {
        let optIn
        try {
          optIn = gh(['variable', 'get', 'PAIR_SOLO_APPROVAL_TOKEN', '--repo', resolveRepo(repo)])
        } catch (error) {
          if (/HTTP 404\b/i.test(String(error.message))) return false
          throw error
        }
        if (optIn.replace(/\s/g, '').toLowerCase() !== 'true') return false
        const policy = fileURLToPath(new URL('../../../../../.pair/knowledge/assets/pr-state.sh', import.meta.url))
        const args = ['-c', 'source "$1" || exit; export HEAD_SHA="$2" PR_AUTHOR="$3" SOLO_APPROVAL_TOKEN=true; jq -r "$(human_token_approval_login_jq_filter)"', 'pair-approval', policy, head, author]
        const input = JSON.stringify([{
          user: { login: comment.authorLogin, type: comment.authorIsUser ? 'User' : '' },
          author_association: comment.authorAssociation,
          performed_via_github_app: comment.performedViaApp || null,
          body: comment.body,
        }])
        return runCli({ bin: 'bash', args, input, label: 'approval-policy' }).trim() === comment.authorLogin
      },
      createCard({ repo, title, body }) {
        const out = gh(['issue', 'create', '--repo', resolveRepo(repo), '--title', title, '--body', body])
        return { url: out.trim().split('\n').pop() }
      },
      updateCard({ repo, id, body }) {
        gh(['issue', 'edit', String(id), '--repo', resolveRepo(repo), '--body', body])
        return { id }
      },
      // A bare `#?<n>` is a card of the bound repo (US-572: `--root`/`--story` are validated here).
      parseCardRef(ref, { repo } = {}) {
        const bare = /^#?(\d+)$/.exec(String(ref ?? ''))
        if (bare) return { id: bare[1], number: Number(bare[1]), inScope: true }
        const m = ISSUE_URL_RE.exec(String(ref ?? ''))
        if (!m) return null
        let bound = repo
        if (bound === undefined) try { bound = resolveRepo() } catch (error) {
          if (error?.kind === 'transient-exhausted' || error?.kind === 'quota') throw error
          /* unresolved: foreign, fail closed */
        }
        return { id: m[3], number: Number(m[3]), inScope: `${m[1]}/${m[2]}` === bound }
      },
      // Close the card (`completed`), then walk up: a parent whose sub-issues are ALL closed is
      // closed too, recursively (merge-and-cascade.md Steps 6.2–6.4). Board state is the caller's.
      closeAndCascade({ id, repo }) {
        closeIssue(id, repo)
        const closed = [Number(id)]
        let child = Number(id)
        for (;;) {
          const parent = parentOf(child, repo)
          if (parent === null) return { closed, stoppedAt: null }
          const siblings = subIssues(parent, repo)
          if (!Array.isArray(siblings) || siblings.some(s => s.state !== 'closed')) return { closed, stoppedAt: parent }
          closeIssue(parent, repo)
          closed.push(parent)
          child = parent
        }
      },
      closeCard({ id, repo, reason }) {
        try {
          const wanted = reason === 'merged' ? 'completed' : reason === 'unmerged' ? 'not planned' : null
          if (!wanted) return { confirmed: false, error: `unknown close reason ${JSON.stringify(reason)}` }
          const before = parseJson(gh(withRepo(['issue', 'view', String(id)], repo).concat(['--json', 'state,stateReason'])), { command: 'gh issue view' })
          if (before.state !== 'CLOSED' || String(before.stateReason).toLowerCase().replace('_', ' ') !== wanted) gh(withRepo(['issue', 'close', String(id), '--reason', wanted], repo))
          const after = parseJson(gh(withRepo(['issue', 'view', String(id)], repo).concat(['--json', 'state,stateReason'])), { command: 'gh issue view' })
          const confirmed = after.state === 'CLOSED' && String(after.stateReason).toLowerCase().replace('_', ' ') === wanted
          return { confirmed, error: confirmed ? null : `read-back: issue state is ${after.state}/${after.stateReason}` }
        } catch (e) {
          return { confirmed: false, error: e.message }
        }
      },
      syncEpic({ id, repo }) {
        try {
          const parent = parentOf(id, repo)
          if (parent === null) return { confirmed: false, gap: 'parent-absent', error: `issue #${id} has no parent` }
          const children = subIssues(parent, repo).map(issue => ({ id: String(issue.number), closed: issue.state === 'closed' }))
          const body = gh(withRepo(['issue', 'view', String(parent)], repo).concat(['--json', 'body', '-q', '.body']))
          const next = updateEpicBody(body, children)
          if (next.trimEnd() !== body.trimEnd()) gh(['issue', 'edit', String(parent), '--repo', resolveRepo(repo), '--body', next])
          const after = gh(withRepo(['issue', 'view', String(parent)], repo).concat(['--json', 'body', '-q', '.body']))
          const confirmed = updateEpicBody(after, children).trimEnd() === after.trimEnd()
          return { confirmed, parent, changed: next.trimEnd() !== body.trimEnd(), error: confirmed ? null : `read-back: epic #${parent} checklist differs` }
        } catch (e) {
          return { confirmed: false, gap: 'epic-sync-failed', error: e.message }
        }
      },
      ensureBoardMembership({ id, repo }) {
        try {
          const slug = resolveRepo(repo)
          const board = resolveBoard(slug)
          if (board.gap) return { confirmed: false, gap: board.gap, error: board.error }
          const before = boardIssue(id, slug)
          if (!before?.id) return { confirmed: false, gap: 'issue-unresolved', error: `issue #${id} has no node id` }
          if (boardItems(before, board).length === 0) {
            const mutation = 'mutation($project:ID!,$content:ID!){addProjectV2ItemById(input:{projectId:$project,contentId:$content}){item{id}}}'
            gh(['api', 'graphql', '-f', `query=${mutation}`, '-F', `project=${board.id}`, '-F', `content=${before.id}`])
          }
          const confirmed = boardItems(boardIssue(id, slug), board).length > 0
          return { confirmed, error: confirmed ? null : `read-back: issue #${id} is absent from ${board.title}` }
        } catch (e) {
          return { confirmed: false, gap: 'membership-write-failed', error: e.message }
        }
      },

      // The card's board `Status` field, written through GraphQL variables (never interpolated) and
      // READ BACK from the mutation's own payload (github-implementation.md, Project Board Status
      // Transitions). Reported, never thrown and never a silent skip: a card that is not a project
      // item, sits on several boards, or whose board has no such option is `confirmed: false`.
      setBoardState({ id, state, repo }) {
        try {
          const slug = resolveRepo(repo)
          const board = resolveBoard(slug)
          if (board.gap) return { applied: state, confirmed: false, gap: board.gap, error: board.error }
          const items = boardItems(boardIssue(id, slug), board)
          if (items.length === 0) return { applied: state, confirmed: false, error: `issue #${id} is not an item of ${board.title} — no board field to write` }
          if (items.length > 1) return { applied: state, confirmed: false, error: `issue #${id} sits on ${items.length} projects (${items.map(i => i.project?.title).join(', ')}) — the board is never guessed` }
          const [item] = items
          const field = (item.project?.fields?.nodes ?? []).find(f => f?.name === 'Status')
          const option = field?.options?.find(o => o.name === state)
          if (!field || !option) return { applied: state, confirmed: false, error: `board "${item.project?.title}" has no Status option "${state}"` }
          const out = parseJson(gh(['api', 'graphql', '-f', `query=${BOARD_MUTATION}`, '-F', `project=${item.project.id}`, '-F', `item=${item.id}`, '-F', `field=${field.id}`, '-f', `option=${option.id}`]), { command: 'gh api graphql mutation' })
          const now = out?.data?.updateProjectV2ItemFieldValue?.projectV2Item?.fieldValueByName?.name
          return { applied: state, confirmed: now === state, error: now === state ? null : `read-back: Status is ${JSON.stringify(now)}` }
        } catch (e) {
          return { applied: state, confirmed: false, error: e.message }
        }
      },
      // US-523: add one label to the CARD, created on first use (A8), READ BACK. Reported, never thrown:
      // a refused write is `confirmed: false` with the reason, so the caller still posts its comment.
      labelCard({ id, label, repo }) {
        try {
          try {
            gh(withRepo(['label', 'create', label, '--description', 'Needs a human review before it proceeds'], repo))
          } catch (e) {
            if (!/already exists/i.test(String(e?.detail ?? e?.message ?? ''))) throw e
          }
          gh(withRepo(['issue', 'edit', String(id), '--add-label', label], repo))
          const now = parseJson(gh(withRepo(['issue', 'view', String(id)], repo).concat(['--json', 'labels'])), { command: 'gh issue view labels' })
          const has = (now?.labels ?? []).some(l => l?.name === label)
          return { applied: label, confirmed: has, error: has ? null : `read-back: label ${JSON.stringify(label)} is not on issue #${id}` }
        } catch (e) {
          return { applied: label, confirmed: false, error: e.message }
        }
      },
      // US-523: remove one label from the CARD (an attended completion clears `needs-review`), READ BACK. Reported, never thrown.
      unlabelCard({ id, label, repo }) {
        try {
          gh(withRepo(['issue', 'edit', String(id), '--remove-label', label], repo))
          const now = parseJson(gh(withRepo(['issue', 'view', String(id)], repo).concat(['--json', 'labels'])), { command: 'gh issue view labels' })
          const has = (now?.labels ?? []).some(l => l?.name === label)
          return { removed: label, confirmed: !has, error: has ? `read-back: label ${JSON.stringify(label)} is still on issue #${id}` : null }
        } catch (e) {
          return { removed: label, confirmed: false, error: e.message }
        }
      },
      // US-572: `--assignee @me` — the login the tracker CLI is authenticated as.
      resolveUser() {
        let login
        try {
          login = gh(['api', 'user', '-q', '.login']).trim()
        } catch (error) {
          if (!/resource not accessible by integration.*HTTP 403/i.test(error.detail ?? '')) throw error
          // Installation credentials have a GraphQL viewer but cannot call REST /user.
          const viewer = parseJson(gh(['api', 'graphql', '-f', 'query=query { viewer { login } }']), { command: 'gh api graphql viewer' })?.data?.viewer?.login
          if (typeof viewer !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*\[bot\]$/.test(viewer))
            throw new HostError('invalid-output', { message: 'gh api graphql viewer: expected an installation bot login', method: 'resolveUser' })
          login = viewer
        }
        if (!login) throw new HostError('invalid-output', { message: 'gh api user: empty login', method: 'resolveUser' })
        return login
      },
      // One marker-keyed comment on the CARD (never the PR thread): the park path's "awaits action".
      commentOnCard({ id, marker, body, repo }) {
        return upsertOnIssue({ number: id, marker, body, repo })
      },
      // The card's comments with their host-reported author (US-647: a maintainer decision may live on the card).
      listCardComments({ id, repo }) {
        return listComments({ pr: id, repo })
      },

      // ── pull-request side (code-host) ──
      // Remote branch deletion through the API: `git push --delete` would run the local pre-push gate.
      deleteBranch({ branch, repo }) {
        const path = assertBranchName(branch).split('/').map(encodeURIComponent).join('/')
        const slug = apiRepo(resolveRepo(repo))
        try {
          gh(['api', '-X', 'DELETE', `${slug}/git/refs/heads/${path}`])
          return { deleted: true }
        } catch (e) {
          // Only GitHub's own "ref is absent" answer means gone; a wrong repo (404) or a protected ref (422) is a failure.
          if (/Reference does not exist/i.test(String(e?.message ?? e))) return { deleted: false, gone: true }
          throw e
        }
      },
      prHead({ pr, repo }) {
        const out = gh(withRepo(['pr', 'view', String(pr)], repo).concat(['--json', 'headRefOid', '-q', '.headRefOid'])).trim()
        if (!SHA_RE.test(out)) throw new HostError('invalid-output', { message: `gh pr view ${pr}: head is not a 40-hex sha: ${JSON.stringify(out)}` })
        return out
      },
      listComments,
      upsertComment({ pr, marker, body, repo }) {
        return upsertOnIssue({ number: pr, marker, body, repo })
      },
      readComment({ id, repo }) {
        const c = parseJson(gh(['api', `repos/${repo}/issues/comments/${id}`]), { command: 'gh api comment' })
        const pr = /\/issues\/(\d+)$/.exec(String(c?.issue_url ?? ''))?.[1]
        // The comment's canonical identity (numeric id, repo of its html_url) and its created/updated times: a
        // decision keyed on the ref's spelling, or on a comment edited after it was posted, would not be the maintainer's.
        const repoOf = /^https:\/\/github\.com\/([^/]+\/[^/]+)\//.exec(String(c?.html_url ?? ''))?.[1]
        return { body: c?.body, authorLogin: c?.user?.login, authorIsUser: c?.user?.type === 'User', pr: pr === undefined ? null : Number(pr), id: c?.id === undefined ? undefined : String(c.id), repo: repoOf, createdAt: c?.created_at, updatedAt: c?.updated_at }
      },
      parseCommentRef(ref, { repo } = {}) {
        const m = COMMENT_URL_RE.exec(String(ref ?? ''))
        return m ? { pr: Number(m[3]), id: m[4], inScope: `${m[1]}/${m[2]}` === repo } : null
      },
      commentRef({ repo, pr, id }) {
        return `https://github.com/${repo}/pull/${Number(pr)}#issuecomment-${id}`
      },
      readCheck,
      readCheckRun,
      readCiChecks,
      workflowCi,
      readLabels,
      isMerged,
      clearPrState,
      // The required check on the EXACT head sha (a commit status). A refused write is reported, not
      // thrown: a token without `repo:status` degrades to advisory (github-implementation.md).
      concludeCheck({ sha, repo, state, description, targetUrl, context = CHECK_CONTEXT }) {
        const args = ['api', '-X', 'POST', `${apiRepo(repo)}/statuses/${sha}`, '-f', `state=${state}`, '-f', `context=${context}`]
        if (description) args.push('-f', `description=${String(description).slice(0, 140)}`)
        if (targetUrl) args.push('-f', `target_url=${targetUrl}`)
        try {
          gh(args)
          return { context, sha, state, published: true, error: null }
        } catch (e) {
          return { context, sha, state, published: false, error: e.message }
        }
      },
      writePrLabel({ pr, repo, label, add }) {
        try {
          if (readLabels({ pr, repo }).includes(label) === add) return { confirmed: true, error: null }
          const endpoint = `${apiRepo(repo)}/issues/${pr}/labels`
          if (add) gh(['api', '-X', 'POST', endpoint, '--input', '-'], { input: JSON.stringify({ labels: [label] }) })
          else gh(['api', '-X', 'DELETE', `${endpoint}/${encodeURIComponent(label)}`])
          const confirmed = readLabels({ pr, repo }).includes(label) === add
          return { confirmed, error: confirmed ? null : `read-back: label ${label} update not confirmed` }
        } catch (e) {
          return { confirmed: false, error: e.message }
        }
      },
      // Exactly one state label: the others removed, this one added, then READ BACK — a label API
      // that silently no-ops must not render a state the PR does not carry.
      setPrState({ pr, repo, label }) {
        try {
          // A merged PR has no premerge state: a re-invoked writer clears instead of restoring (US-599).
          if (mergedSafe({ pr, repo })) return clearPrState({ pr, repo })
          const before = readLabels({ pr, repo })
          const removed = before.filter(l => STATE_LABELS.includes(l) && l !== label)
          for (const l of removed) gh(['api', '-X', 'DELETE', `${apiRepo(repo)}/issues/${pr}/labels/${encodeURIComponent(l)}`])
          if (!before.includes(label)) gh(['api', '-X', 'POST', `${apiRepo(repo)}/issues/${pr}/labels`, '--input', '-'], { input: JSON.stringify({ labels: [label] }) })
          const after = readLabels({ pr, repo })
          const confirmed = after.includes(label) && !after.some(l => STATE_LABELS.includes(l) && l !== label)
          return { applied: label, removed, confirmed, error: confirmed ? null : `read-back: labels are ${JSON.stringify(after)}` }
        } catch (e) {
          return { applied: label, removed: [], confirmed: false, error: e.message }
        }
      },
      // Exactly one `<family>:<value>` label of that family: the family's other values removed, this
      // one added, then READ BACK — a family/value outside CLASSIFICATION_FAMILIES is refused before
      // any write (off-cycle fix for PR #516: the review is the only writer of these tags).
      setClassification({ pr, repo, family, value }) {
        const values = CLASSIFICATION_FAMILIES[family]
        if (!values) throw new HostError('invalid-input', { message: `setClassification: unknown family ${JSON.stringify(family)} (expected ${Object.keys(CLASSIFICATION_FAMILIES).join(' | ')})`, method: 'setClassification' })
        if (!values.includes(value)) throw new HostError('invalid-input', { message: `setClassification: ${family} has no value ${JSON.stringify(value)} (expected ${values.join(' | ')})`, method: 'setClassification' })
        const label = `${family}:${value}`
        try {
          const before = readLabels({ pr, repo })
          const removed = before.filter(l => l.startsWith(`${family}:`) && l !== label)
          for (const l of removed) gh(['api', '-X', 'DELETE', `${apiRepo(repo)}/issues/${pr}/labels/${encodeURIComponent(l)}`])
          if (!before.includes(label)) gh(['api', '-X', 'POST', `${apiRepo(repo)}/issues/${pr}/labels`, '--input', '-'], { input: JSON.stringify({ labels: [label] }) })
          const after = readLabels({ pr, repo })
          const confirmed = after.includes(label) && !after.some(l => l.startsWith(`${family}:`) && l !== label)
          return { applied: label, removed, confirmed, error: confirmed ? null : `read-back: labels are ${JSON.stringify(after)}` }
        } catch (e) {
          return { applied: label, removed: [], confirmed: false, error: e.message }
        }
      },
      // merge-and-cascade.md CLI fallback: `gh pr merge <n> --squash --subject <title> --body <body>`.
      merge({ pr, repo, strategy = 'squash', message = '', headSha }) {
        if (!['squash', 'merge', 'rebase'].includes(strategy)) throw new HostError('unsupported', { message: `merge strategy ${JSON.stringify(strategy)} (expected squash | merge | rebase)`, method: 'merge' })
        if (headSha !== undefined && !(typeof headSha === 'string' && SHA_RE.test(headSha))) throw new HostError('invalid-input', { message: `merge headSha is not a 40-hex sha: ${JSON.stringify(headSha)}`, method: 'merge' })
        const [subject, ...rest] = String(message).split('\n')
        const args = withRepo(['pr', 'merge', String(pr), `--${strategy}`], repo)
        // Pinned to the reviewed head: the host refuses when the PR head moved since it was read.
        if (headSha) args.push('--match-head-commit', headSha)
        if (subject) args.push('--subject', subject)
        if (rest.join('\n').trim()) args.push('--body', rest.join('\n').replace(/^\n+/, ''))
        try {
          gh(args)
        } catch (error) {
          if (error?.kind !== 'transient-exhausted' || !headSha) throw error
          const state = parseJson(gh(withRepo(['pr', 'view', String(pr), '--json', 'state,headRefOid'], repo)), { command: 'gh pr view' })
          if (state.state !== 'MERGED' || state.headRefOid !== headSha) throw error
        }
        return { merged: true, pr: Number(pr), strategy }
      },
    }
  },
})
