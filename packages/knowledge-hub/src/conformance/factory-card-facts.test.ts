import { fileSystemService } from '@pair/content-ops'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const scripts = '../../dataset/.skills/capability/workflow/scripts'
const { bindHosts } = await import(`${scripts}/host/index.mjs`)
const { workflowCards } = await import(`${scripts}/card-facts.mjs`)

const dirs: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) fileSystemService.rmSync(dir, { recursive: true, force: true })
})

function fakeCli(source: string) {
  const dir = fileSystemService.mkdtempSync(join(tmpdir(), 'pair-factory-card-facts-'))
  dirs.push(dir)
  const bin = join(dir, 'cli')
  const callLog = join(dir, 'calls')
  fileSystemService.writeFileSync(
    bin,
    `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(callLog)}, args.join(' ') + '\\n')
const json = value => console.log(JSON.stringify(value))
${source}`,
  )
  fileSystemService.chmodSync(bin, 0o755)
  return { bin, calls: () => fileSystemService.readFileSync(callLog) }
}

function githubBacklog() {
  const { bin: ghBin, calls } = fakeCli(
    `
const issue = (number, { body = '', labels = [], label, type, closed = false } = {}) => ({
  number, body, title: 'Card ' + number, labels: (label ? [label] : labels).map(name => ({ name })),
  type: type ? { name: type } : null, state: closed ? 'closed' : 'open',
  state_reason: closed ? 'completed' : null, assignees: [],
  repository_url: 'https://api.github.com/repos/owner/repo',
})
const rows = {
  10: issue(10, { label: 'user story', body: 'Depends on #40' }),
  11: issue(11, { type: 'Bug', body: 'Depends on #41' }),
  12: issue(12, { label: 'bug', body: 'Depends on #40' }),
  13: issue(13, { labels: ['bug', 'user story'], body: '## Story Statement' }),
  16: issue(16, { type: 'Bug', label: 'user story', body: '## Story Statement' }),
  14: issue(14, { label: 'user story' }),
  15: issue(15, { label: 'user story' }),
  20: issue(20, { label: 'epic' }),
  21: issue(21, { type: 'Feature', label: 'epic' }),
  22: issue(22, { labels: ['epic', 'feature'] }),
  30: issue(30, { label: 'initiative' }),
  40: issue(40, { closed: true }),
  41: issue(41),
  42: issue(42, { closed: true }),
}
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
    else if (id === '14') json(rows[21])
    else if (id === '15') json(rows[22])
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
  const host = bindHosts({
    binding: { pmTool: 'github', codeHost: 'github' },
    transport: { ghBin, storyLabel: 'user story', wayOfWorking: '- `pm-project`: `Delivery`' },
  })
  return { host, calls }
}

function azureBacklog(wayOfWorking = '') {
  const { bin: azBin } = fakeCli(`
const item = (id, type, parent) => ({
  id, fields: { 'System.WorkItemType': type, 'System.Title': 'Card ' + id, 'System.State': 'New' },
  relations: parent ? [{ rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/o/_apis/wit/workItems/' + parent }] : [],
})
const rows = {
  1: item(1, 'Product Backlog Item', 2), 2: item(2, 'Feature', 3), 3: item(3, 'Epic'),
  4: item(4, 'Requirement', 5), 5: item(5, 'Epic', 6), 6: item(6, 'Portfolio'),
}
json(rows[args[args.indexOf('--id') + 1]])
`)
  return bindHosts({
    binding: { pmTool: 'azure-devops', codeHost: 'azure-devops' },
    transport: { azBin, wayOfWorking },
  })
}

function linearBacklog() {
  vi.stubEnv('LINEAR_API_KEY', 'test-key')
  const { bin: curlBin } = fakeCli(`
const issue = (identifier, label, parent = null) => ({
  identifier, title: identifier, description: '', state: { name: 'Todo', type: 'unstarted' },
  labels: { nodes: [{ name: label }] }, parent,
})
const epic = issue('ENG-2', 'epic')
const rows = { 'ENG-1': issue('ENG-1', 'user story', epic), 'ENG-2': epic }
const { variables } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
json({ data: { issue: rows[variables.id] } })
process.stdout.write('200')
`)
  return bindHosts({
    binding: { pmTool: 'linear', codeHost: 'github' },
    transport: { curlBin, wayOfWorking: '- `linear-team`: `ENG`' },
  })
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
    ['14', 'a native Feature labelled epic', '21'],
    ['15', 'an issue labelled epic and feature', '22'],
  ])('reads the parent of card %s, %s, as an epic (R950-01)', (cards, _case, id) => {
    const { host } = githubBacklog()

    expect(workflowCards(host, { cards, factoryFacts: ['ancestors'] }).cards[0].ancestors).toEqual([
      { id, type: 'epic' },
    ])
  })

  it.each([
    ['13', 'a story labelled bug (R950-01)'],
    ['16', 'a native Bug labelled user story (R950-05)'],
  ])('reads card %s, %s, as a bug', (cards, _case) => {
    const { host } = githubBacklog()

    expect(workflowCards(host, { cards, factoryFacts: ['type'] }).cards[0].cardType).toBe('bug')
  })

  const customTypes = `## Work Item Type Mapping

| pair Concept | Work Item Type |
| ------------ | -------------- |
| Initiative   | Portfolio      |
| Epic         | Epic           |
| User Story   | Requirement    |
`
  it.each([
    ['default', '', '1', ['2', '3']],
    ['adopted', customTypes, '4', ['5', '6']],
  ])(
    'maps Azure work item types with the %s table (R950-01)',
    (_case, wayOfWorking, cards, [epic, initiative]) => {
      const { cards: facts } = workflowCards(azureBacklog(wayOfWorking), {
        cards,
        factoryFacts: ['type', 'ancestors'],
      })

      expect(facts[0]).toMatchObject({
        cardType: 'story',
        ancestors: [
          { id: epic, type: 'epic' },
          { id: initiative, type: 'initiative' },
        ],
      })
    },
  )

  it('keeps the filesystem level of an epic labelled feature (R950-01)', () => {
    const root = fileSystemService.mkdtempSync(join(tmpdir(), 'pair-factory-card-facts-'))
    dirs.push(root)
    const backlog = join(root, '.pair/adoption/product/backlog')
    for (const [file, text] of [
      ['01-initiatives/01-data.md', '# Data\n'],
      ['02-epics/01-01-import.md', '# Import\n\n**Labels**: feature\n'],
      ['03-user-stories/01-01-001-read.md', '# Read\n'],
    ] as const) {
      fileSystemService.mkdirSync(join(backlog, file, '..'), { recursive: true })
      fileSystemService.writeFileSync(join(backlog, file), text)
    }
    const host = bindHosts({
      binding: { pmTool: 'filesystem', codeHost: null },
      transport: { root },
    })

    expect(
      workflowCards(host, { cards: '01-01-001', factoryFacts: ['ancestors'] }).cards[0].ancestors,
    ).toEqual([
      { id: '01-01', type: 'epic' },
      { id: '01', type: 'initiative' },
    ])
  })

  it('reads a Linear epic and reports its initiative as unreadable (R950-02)', () => {
    const { cards } = workflowCards(linearBacklog(), {
      cards: 'ENG-1',
      factoryFacts: ['ancestors'],
    })

    expect(cards[0]).toMatchObject({
      ancestors: [{ id: 'ENG-2', type: 'epic' }],
      factErrors: { initiative: expect.stringMatching(/Linear/) },
    })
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

  it('reads no ancestors or dependencies for a closed card (R950-04)', () => {
    const { host, calls } = githubBacklog()
    const { cards } = workflowCards(host, {
      cards: '40',
      factoryFacts: ['ancestors', 'dependenciesClosed'],
    })

    expect(cards[0]).toMatchObject({ id: '40', closed: true })
    expect(calls()).not.toMatch(/\/parent|\/dependencies\//)
  })

  it('reads no board status for a closed card (R950-06)', () => {
    const { host, calls } = githubBacklog()
    const { cards } = workflowCards(host, { cards: '40', factoryFacts: ['status'] })

    expect(cards[0]).toMatchObject({ id: '40', closed: true })
    expect(calls()).not.toMatch(/fieldValueByName/)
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
