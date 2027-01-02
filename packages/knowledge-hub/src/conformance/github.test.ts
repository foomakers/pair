import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileURLToPath } from 'node:url'
import { fileSystemService } from '@pair/content-ops'

// #939 AC1, AC4. Record the real adapter's gh boundary, including JSON sent via stdin.
const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawnSync: spawn }))
const adapterPath = '../../dataset/.skills/capability/workflow/scripts/host/github.mjs'
const github = (await import(adapterPath)).default
const repo = 'owner/repo'
const issues = `repos/${repo}/issues`
const card = { repo, id: '12' }
const issue = `${issues}/12`
const body = '## Story\r\n\n  café 🐈  \n'
const url = 'https://github.com/owner/repo/issues/12'

function record(...replies: unknown[]) {
  const calls: { request: string; data?: unknown }[] = []
  spawn.mockImplementation((_bin: string, args: string[], { input }: { input?: string }) => {
    const [command, ...rest] = args
    const method = rest.findIndex(a => a === '-X' || a === '--method')
    const verb = method < 0 ? 'GET' : rest.splice(method, 2)[1]
    const path = rest.find(a => !a.startsWith('-'))
    const request = command === 'api' ? `${verb} ${path}` : args.join(' ')
    calls.push({ request, ...(input && { data: JSON.parse(input) }) })
    const reply = replies.shift()
    if (reply instanceof Error) return { status: 1, stderr: reply.message }
    const stdout = typeof reply === 'string' ? reply : JSON.stringify(reply)
    return { status: 0, stdout }
  })
  const host = github.instantiate({ ghBin: 'record-gh', wayOfWorking: '`pm-project`: `Pair`' })
  return { calls, host }
}

afterEach(() => {
  spawn.mockReset()
  vi.restoreAllMocks()
})

describe('#939 GitHub cards over REST', () => {
  it('keeps the raw body bytes used by cardHash, including the CLI newline', () => {
    const { host, calls } = record(body + '\n')
    expect(host.readCard('12', { repo }).body).toBe(body + '\n')
    expect(calls).toEqual([{ request: `GET ${issue}` }])
    expect(spawn.mock.calls[0][1].join(' ')).toContain('.body')
  })

  it.each([
    ['open', null, 'OPEN', ''],
    ['open', 'reopened', 'OPEN', 'REOPENED'],
    ['closed', 'completed', 'CLOSED', 'COMPLETED'],
    ['closed', 'not_planned', 'CLOSED', 'NOT_PLANNED'],
  ])('returns just the requested state fields for %s / %s', (state, reason, expected, why) => {
    const { host, calls } = record({ state, state_reason: reason, body })
    expect(host.readCard(12, { repo, fields: ['state', 'stateReason'] })).toEqual({
      state: expected,
      stateReason: why,
    })
    expect(calls).toEqual([{ request: `GET ${issue}` }])
  })

  it('projects selection fields without REST-only keys or a body terminator', () => {
    const createdAt = '2026-01-02T12:34:00Z'
    const closedAt = '2026-02-03T01:00:00Z'
    const { host } = record({
      number: 12,
      html_url: url,
      title: 'Title',
      body,
      created_at: createdAt,
      closed_at: closedAt,
      labels: [{ id: 10, node_id: 'L1', name: 'bug', color: 'ee4400', description: null }],
      assignees: [{ node_id: 'U1', id: 7, login: 'person', name: 'Person' }],
    })
    const fields = ['title', 'body', 'labels', 'assignees', 'createdAt', 'closedAt']
    expect(host.readCard('#12', { repo, fields })).toEqual({
      title: 'Title',
      body,
      labels: [{ id: 'L1', name: 'bug', color: 'ee4400', description: '' }],
      assignees: [{ id: 'U1', login: 'person', databaseId: 7, name: 'Person' }],
      createdAt,
      closedAt,
    })
  })

  it('resolves missing assignee names from REST profiles only when requested (#939 AC4)', () => {
    const row = {
      title: 'Title',
      assignees: [
        { node_id: 'U1', id: 7, login: 'person' },
        { node_id: 'U2', id: 8, login: 'other' },
      ],
    }
    const { host, calls } = record(row, row, { name: 'Person' }, { name: null })
    expect(host.readCard(12, { repo, fields: ['title'] })).toEqual({ title: 'Title' })
    expect(host.readCard(12, { repo, fields: ['assignees'] }).assignees).toEqual([
      { id: 'U1', login: 'person', databaseId: 7, name: 'Person' },
      { id: 'U2', login: 'other', databaseId: 8, name: '' },
    ])
    expect(calls.map(c => c.request)).toEqual([
      `GET ${issue}`,
      `GET ${issue}`,
      'GET users/person',
      'GET users/other',
    ])
  })

  it('keeps empty issue fields and accepts an in-scope URL', () => {
    const { host, calls } = record({ title: 'Title', body: null, closed_at: null })
    expect(host.readCard(url, { repo, fields: ['title', 'body', 'closedAt'] })).toEqual({
      title: 'Title',
      body: '',
      closedAt: null,
    })
    expect(calls).toEqual([{ request: `GET ${issue}` }])
  })

  it('resolves the checkout and scopes search to open issues, including special characters', () => {
    const term = '"A+B & C" in:title'
    const row = { number: 12, html_url: url, title: 'A+B & C', body, state: 'open' }
    const { host, calls } = record(repo + '\n', { items: [row] })
    expect(host.findCards({ search: term })).toEqual([{ number: 12, url, title: row.title, body }])
    expect(calls[0].request).toBe('GET repos/{owner}/{repo}')
    expect(calls[1].request).toMatch(/^GET search\/issues\?/)
    const params = new URLSearchParams(calls[1].request.split('?')[1])
    expect(params.get('q')).toContain(term)
    expect(params.get('q')).toContain(`repo:${repo}`)
    expect(params.get('q')).toMatch(/(is|type):issue\b/)
    expect(params.get('q')).toMatch(/(is|state):open\b/)
  })

  it('creates a card and edits only the body', () => {
    const title = 'Title'
    const { host, calls } = record({ html_url: url, title, body }, { body: 'edit' })
    expect(host.createCard({ repo, title, body })).toEqual({ url })
    expect(host.updateCard({ ...card, body: 'edit' })).toEqual({ id: '12' })
    expect(calls).toEqual([
      { request: `POST ${issues}`, data: { title, body } },
      { request: `PATCH ${issue}`, data: { body: 'edit' } },
    ])
  })

  it('replays a transient search but never a lost edit', () => {
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    const { host, calls } = record(new Error('HTTP 503'), { items: [] }, new Error('HTTP 503'))
    expect(host.findCards({ repo, search: 'absent' })).toEqual([])
    expect(() => host.updateCard({ ...card, body })).toThrow(/host-transient/)
    expect(calls.map(c => c.request)).toEqual([
      calls[0].request,
      calls[0].request,
      `PATCH ${issue}`,
    ])
  })

  it.each([
    ['merged', 'completed', true],
    ['unmerged', 'not_planned', false],
  ] as const)('checks the host reason after closing as %s', (reason, state_reason, confirmed) => {
    const data = { state: 'closed', state_reason }
    const { host, calls } = record({ state: 'open' }, data, confirmed ? data : { state: 'open' })
    expect(host.closeCard({ ...card, reason }).confirmed).toBe(confirmed)
    expect(calls).toEqual([
      { request: `GET ${issue}` },
      { request: `PATCH ${issue}`, data },
      { request: `GET ${issue}` },
    ])
  })

  it('cascades a completed close only after verifying all siblings', () => {
    const { host, calls } = record(
      {},
      { number: 2 },
      [{ state: 'closed' }],
      {},
      new Error('HTTP 404'),
    )
    expect(host.closeAndCascade(card)).toEqual({ closed: [12, 2], stoppedAt: null })
    const data = { state: 'closed', state_reason: 'completed' }
    expect(calls).toEqual([
      { request: `PATCH ${issue}`, data },
      { request: `GET ${issue}/parent` },
      { request: `GET ${issues}/2/sub_issues` },
      { request: `PATCH ${issues}/2`, data },
      { request: `GET ${issues}/2/parent` },
    ])
  })

  it('confirms a changed epic checklist against a fresh body', () => {
    const { host, calls } = record(
      { number: 2 },
      [{ number: 12, state: 'closed' }],
      '- [ ] #12\n',
      {},
      '- [x] #12\n',
    )
    expect(host.syncEpic(card)).toMatchObject({ confirmed: true, changed: true, parent: 2 })
    expect(calls.slice(2)).toEqual([
      { request: `GET ${issues}/2` },
      { request: `PATCH ${issues}/2`, data: { body: '- [x] #12\n' } },
      { request: `GET ${issues}/2` },
    ])
  })

  it('adds and removes one label, encoding its path and checking both read-backs', () => {
    const label = 'team:api/ui'
    const { host, calls } = record({}, [], { labels: [{ name: label }] }, [], {
      labels: [{ name: label }],
    })
    expect(host.labelCard({ ...card, label })).toMatchObject({ applied: label, confirmed: true })
    expect(host.unlabelCard({ ...card, label })).toMatchObject({ removed: label, confirmed: false })
    expect(calls[0].request).toMatch(/^(label create |POST repos\/owner\/repo\/labels$)/)
    expect(calls.slice(1)).toEqual([
      { request: `POST ${issue}/labels`, data: { labels: [label] } },
      { request: `GET ${issue}` },
      { request: `DELETE ${issue}/labels/team%3Aapi%2Fui` },
      { request: `GET ${issue}` },
    ])
  })
})

// #939 AC1, AC3.
describe('#939 GitHub pull requests over REST', () => {
  const head = 'a'.repeat(40)
  const pull = `repos/${repo}/pulls/7`
  const merged = { merged_at: '2026-01-01T00:00:00Z', head: { sha: head } }

  it.each([7, '7', `https://github.com/${repo}/pull/7`])(
    'reads head and merged state for %s',
    pr => {
      const { host, calls } = record({ head: { sha: head } }, merged)
      expect(host.prHead({ pr, repo })).toBe(head)
      expect(host.isMerged({ pr, repo })).toBe(true)
      expect(calls).toEqual([{ request: `GET ${pull}` }, { request: `GET ${pull}` }])
    },
  )

  it('finds a pull request by branch, preferring the open one', () => {
    const rows = [
      { number: 9, state: 'closed' },
      { number: 7, state: 'open' },
    ]
    const { host, calls } = record(rows, { head: { sha: head } })
    expect(host.prHead({ pr: 'feature/a&b', repo })).toBe(head)
    expect(calls[0].request).toBe(
      `GET repos/${repo}/pulls?head=owner%3Afeature%2Fa%26b&state=all&per_page=100`,
    )
    expect(calls[1].request).toBe(`GET ${pull}`)
  })

  it('merges pinned to the reviewed head', () => {
    const { host, calls } = record({ merged: true })
    const message = 'Subject\n\nBody\n'
    expect(host.merge({ pr: 7, repo, headSha: head, message })).toEqual({
      merged: true,
      pr: 7,
      strategy: 'squash',
    })
    const data = {
      merge_method: 'squash',
      sha: head,
      commit_title: 'Subject',
      commit_message: 'Body\n',
    }
    expect(calls).toEqual([{ request: `PUT ${pull}/merge`, data }])
  })

  it('refuses a moved head', () => {
    const { host, calls } = record(new Error('HTTP 409: Head branch was modified'))
    expect(() => host.merge({ pr: 7, repo, headSha: head })).toThrow(/409/)
    expect(calls).toEqual([
      { request: `PUT ${pull}/merge`, data: { merge_method: 'squash', sha: head } },
    ])
  })

  it.each([
    ['confirms', merged, true],
    ['rejects another head', { ...merged, head: { sha: 'b'.repeat(40) } }, false],
    ['rejects an unmerged PR', { merged_at: null, head: { sha: head } }, false],
  ])('after a lost merge response, the read-back %s', (_name, row, ok) => {
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    const { host, calls } = record(new Error('HTTP 503'), row)
    const run = () => host.merge({ pr: 7, repo, headSha: head })
    if (ok) expect(run().merged).toBe(true)
    else expect(run).toThrow(/host-transient/)
    expect(calls.map(c => c.request)).toEqual([`PUT ${pull}/merge`, `GET ${pull}`])
  })
})

// #939 AC1, AC2, AC5, AC8.
describe('#939 GitHub board over REST Projects v2', () => {
  const projects = 'orgs/owner/projectsV2'
  const base = `${projects}/3`
  const project = { node_id: 'P3', number: 3, title: 'Pair', closed_at: null }
  const options = [
    { id: 'o1', name: { raw: 'Todo' } },
    { id: 'o2', name: { raw: 'Review' } },
  ]
  const fields = [{ id: 5, name: 'Status', data_type: 'single_select', options }]
  const item = (number = 12, option = options[0], slug = repo) => ({
    id: 90,
    content_type: 'Issue',
    content: { number, repository_url: `https://api.github.com/repos/${slug}` },
    fields: [{ id: 5, value: option }],
  })
  const items = `${base}/items?per_page=100&fields=5`
  const boardReads = [
    { request: `GET ${projects}?per_page=100` },
    { request: `GET ${base}/fields?per_page=100` },
    { request: `GET ${items}&q=12` },
  ]

  it('reads the Status of a member', () => {
    const { host, calls } = record([project], fields, [item()])
    expect(host.boardItems(card)).toEqual([{ status: { optionId: 'o1', name: 'Todo' } }])
    expect(calls).toEqual(boardReads)
  })

  it('ignores number-prefix and other-repository hits, paging the board before "not a member"', () => {
    const others = [item(120), item(12, options[0], 'owner/other')]
    const { host, calls } = record([project], fields, others, others)
    expect(host.boardItems(card)).toEqual([])
    expect(calls).toEqual([...boardReads, { request: `GET ${items}` }])
  })

  it('uses only the adopted board among several', () => {
    const other = { node_id: 'P4', number: 4, title: 'Other', closed_at: null }
    const { host, calls } = record([other, project], fields, [item()])
    expect(host.boardItems(card)).toHaveLength(1)
    expect(calls).toEqual(boardReads)
  })

  it('returns projectItems with the card fields', () => {
    const { host } = record({ state: 'open' }, [project], fields, [item()])
    expect(host.readCard(12, { repo, fields: ['state', 'projectItems'] })).toEqual({
      state: 'OPEN',
      projectItems: [{ status: { optionId: 'o1', name: 'Todo' }, title: 'Pair' }],
    })
  })

  it('keeps native card type and lazy board fields together (#920, #939 AC4)', () => {
    const { host, calls } = record(
      { number: 12, type: { name: 'Bug' }, state: 'open', body: null },
      [project],
      fields,
      [item()],
    )
    const result = host.readCard(12, {
      repo,
      fields: ['cardType', 'state', 'body', 'projectItems'],
    })
    expect(result).toMatchObject({ cardType: 'bug', state: 'open', body: null })
    expect(calls).toEqual([{ request: `GET ${issue}` }])
    expect(result.projectItems).toEqual([
      { status: { optionId: 'o1', name: 'Todo' }, title: 'Pair' },
    ])
  })

  it('reads a user-owned board from the users endpoint', () => {
    const { host, calls } = record(new Error('HTTP 404'), [project], fields, [item()])
    expect(host.boardItems(card)).toHaveLength(1)
    expect(calls[1].request).toBe('GET users/owner/projectsV2?per_page=100')
    expect(calls[2].request).toBe('GET users/owner/projectsV2/3/fields?per_page=100')
  })

  it('adds a non-member and reads the new item back', () => {
    const { host, calls } = record([project], fields, [], [], { id: 90 }, item())
    expect(host.ensureBoardMembership(card)).toEqual({ confirmed: true, error: null })
    expect(calls.slice(4)).toEqual([
      {
        request: `POST ${base}/items`,
        data: { type: 'Issue', owner: 'owner', repo: 'repo', number: 12 },
      },
      { request: `GET ${base}/items/90` },
    ])
  })

  it.each([
    ['confirms the written value', options[1], true],
    ['reports a read-back mismatch', options[0], false],
  ])('writes Status and %s', (_name, stored, confirmed) => {
    const { host, calls } = record([project], fields, [item()], item(12, stored))
    expect(host.setBoardState({ ...card, state: 'Review' })).toMatchObject({ confirmed })
    expect(calls.slice(3)).toEqual([
      { request: `PATCH ${base}/items/90`, data: { fields: [{ id: 5, value: 'o2' }] } },
    ])
  })

  it('does not write a missing option', () => {
    const { host, calls } = record([project], fields, [item()])
    expect(host.setBoardState({ ...card, state: 'Nope' })).toMatchObject({ confirmed: false })
    expect(calls).toEqual(boardReads)
  })

  it('reports a typed gap, and no GraphQL call, on a host without REST Projects', () => {
    const missing = new Error('HTTP 404')
    const { host, calls } = record(missing, missing, missing, missing)
    expect(host.setBoardState({ ...card, state: 'Review' })).toMatchObject({
      confirmed: false,
      gap: 'board-unsupported',
      error: expect.stringContaining('users/owner/projectsV2'),
    })
    expect(() => host.boardItems(card)).toThrow(expect.objectContaining({ kind: 'unsupported' }))
    expect(calls.some(c => c.request.includes('graphql'))).toBe(false)
  })

  // AC5: the only GraphQL left has no REST equivalent; no GraphQL-backed `gh` subcommand remains.
  it('keeps GraphQL to the allowlist', () => {
    const source = fileSystemService.readFileSync(
      fileURLToPath(new URL(adapterPath, import.meta.url)),
    )
    const calls = source.match(
      /\['api', 'graphql', '-f', [^\]]*?(LINKED_QUERY|viewer \{ login \})/g,
    )
    expect(calls).toHaveLength(2)
    expect(source.match(/'graphql', '-f'/g)).toHaveLength(2)
    expect(source).not.toMatch(/gh\((withRepo\()?\['(issue|pr|project|repo)'/)
  })
})
