import { fileSystemService } from '@pair/content-ops'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const scripts = '../../dataset/.skills/capability/workflow/scripts'
const { bindHosts } = await import(`${scripts}/host/index.mjs`)
const { workflowCards } = await import(`${scripts}/card-facts.mjs`)

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fileSystemService.rmSync(dir, { recursive: true, force: true })
})

function githubBacklog() {
  const dir = fileSystemService.mkdtempSync(join(tmpdir(), 'pair-factory-card-facts-'))
  dirs.push(dir)
  const ghBin = join(dir, 'gh')
  const callLog = join(dir, 'calls')
  fileSystemService.writeFileSync(
    ghBin,
    `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(callLog)}, args.join(' ') + '\\n')

const issue = (number, { body = '', label, type, closed = false } = {}) => ({
  number, body, title: 'Card ' + number, labels: label ? [{ name: label }] : [],
  type: type ? { name: type } : null, state: closed ? 'closed' : 'open',
  state_reason: closed ? 'completed' : null, assignees: [],
  repository_url: 'https://api.github.com/repos/owner/repo',
})
const rows = {
  10: issue(10, { label: 'user story', body: 'Depends on #40' }),
  11: issue(11, { type: 'Bug', body: 'Depends on #41' }),
  12: issue(12, { label: 'bug', body: 'Depends on #40' }),
  20: issue(20, { label: 'epic' }),
  30: issue(30, { label: 'initiative' }),
  40: issue(40, { closed: true }),
  41: issue(41),
  42: issue(42, { closed: true }),
}
const json = value => console.log(JSON.stringify(value))
const fail = message => { console.error(message); process.exit(1) }

if (args[0] === 'repo' && args[1] === 'view') {
  console.log('owner/repo')
} else if (args[0] === 'project' && args[1] === 'list') {
  json({ projects: [{ id: 'P1', title: 'Delivery', number: 1 }] })
} else if (args[0] === 'issue' && args[1] === 'view' && rows[args[2]]) {
  const row = rows[args[2]]
  const card = { ...row, state: row.state.toUpperCase(), stateReason: row.state_reason?.toUpperCase(), projectItems: [] }
  if (args.includes('-q')) console.log(card.body)
  else json(Object.fromEntries(args[args.indexOf('--json') + 1].split(',').map(key => [key, card[key]])))
} else if (args[0] === 'api' && args[1] === 'graphql' && args.some(arg => arg.includes('fieldValueByName'))) {
  json({ data: { repository: { issue: { projectItems: { nodes: [{
    project: { id: 'P1' }, fieldValueByName: { name: 'Ready' },
  }] } } } } })
} else if (args[0] === 'api') {
  const path = args.find(arg => arg.startsWith('repos/'))?.split('?')[0]
  const match = /\\/issues(?:\\/(\\d+))?(?:\\/(.*))?$/.exec(path ?? '')
  if (!match) fail('unexpected gh command: ' + args.join(' '))
  const [, id, relation] = match
  if (!id) json([rows[10], rows[11], rows[12], { number: 99, pull_request: {} }])
  else if (relation === 'parent') {
    if (id === '10') json(rows[20])
    else if (id === '20') json(rows[30])
    else if (id === '11') fail('HTTP 403: parent unavailable')
    else fail('HTTP 404: Not Found')
  } else if (relation === 'dependencies/blocked_by') {
    const native = { 10: 41, 11: 42, 12: 42 }[id]
    json(native ? [rows[native]] : [])
  } else if (!relation && rows[id]) json(rows[id])
  else fail('unexpected gh command: ' + args.join(' '))
} else {
  fail('unexpected gh command: ' + args.join(' '))
}
`,
  )
  fileSystemService.chmodSync(ghBin, 0o755)
  const host = bindHosts({
    binding: { pmTool: 'github', codeHost: 'github' },
    transport: { ghBin, storyLabel: 'user story', wayOfWorking: '- `pm-project`: `Delivery`' },
  })
  return { host, calls: () => fileSystemService.readFileSync(callLog) }
}

describe('Factory card facts (#920 AC4)', () => {
  it('includes and identifies story and bug cards when type is requested', () => {
    const { host } = githubBacklog()
    const { cards } = workflowCards(host, { factoryFacts: ['type'] })

    expect(cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: '10', cardType: 'story' }),
        expect.objectContaining({ id: '11', cardType: 'bug' }),
        expect.objectContaining({ id: '12', cardType: 'bug' }),
      ]),
    )
    expect(cards).toHaveLength(3)
  })

  it('returns the epic then initiative for their story', () => {
    const { host } = githubBacklog()
    const { cards } = workflowCards(host, { cards: '10', factoryFacts: ['ancestors'] })

    expect(cards[0].ancestors).toEqual([
      { id: '20', type: 'epic' },
      { id: '30', type: 'initiative' },
    ])
  })

  it.each([
    ['10', 'an open native dependency', false],
    ['11', 'an open declared dependency', false],
    ['12', 'closed native and declared dependencies', true],
  ])('reports card %s with %s as dependenciesClosed=%s', (id, _case, expected) => {
    const { host } = githubBacklog()
    const { cards } = workflowCards(host, { cards: id, factoryFacts: ['dependenciesClosed'] })

    expect(cards[0].dependenciesClosed).toBe(expected)
  })

  it('reports an unreadable parent lookup under the requested fact', () => {
    const { host } = githubBacklog()
    const { cards } = workflowCards(host, { cards: '11', factoryFacts: ['ancestors'] })

    expect(cards[0]).toMatchObject({
      id: '11',
      factErrors: { ancestors: expect.stringMatching(/parent unavailable/i) },
    })
  })

  it('reads no enrichment for an explicit empty factory fact list', () => {
    const { host, calls } = githubBacklog()
    const { cards } = workflowCards(host, { cards: '10', factoryFacts: [] })

    expect(cards[0].id).toBe('10')
    expect(calls()).not.toMatch(/projectItems|project list|\/parent|\/dependencies\//)
  })

  it('preserves story inventory and board status for workflow callers', () => {
    const { host, calls } = githubBacklog()
    const { cards } = workflowCards(host)

    expect(cards).toMatchObject([{ id: '10', boardState: 'Ready' }])
    expect(calls()).not.toMatch(/\/parent|\/dependencies\//)
  })
})
