import { matches } from '.'
import { validateFactory, type FactoryCriterion } from '..'
import { parseConfiguration } from '../configuration'
import { parseWorkflow } from '../grammar/parse'
import { effectiveSelection, orderCards, selectFactoryCards } from './'

const card = { labels: ['risk:red', 'cost:green'], status: 'Review', assignee: 'ann' }

describe('label filter (#680 T-7)', () => {
  it.each([
    [{}, true],
    [{ has: ['risk:red', 'risk:yellow'] }, true],
    [{ has: ['risk:yellow'] }, false],
    [{ lacks: ['risk:yellow'] }, true],
    [{ lacks: ['risk:red', 'x'] }, false],
    [{ status: ['Review', 'Done'] }, true],
    [{ status: ['Done'] }, false],
    [{ assignee: ['bob'] }, false],
    [{ has: ['risk:red'], status: ['Done'] }, false],
  ])('%j → %s', (filter, expected) => expect(matches(filter, card)).toBe(expected))
  it('a card with no status or assignee fails a filter on them', () => {
    expect(matches({ status: ['Review'] }, { labels: [] })).toBe(false)
    expect(matches({ assignee: ['ann'] }, { labels: [] })).toBe(false)
  })
})

describe('batch', () => {
  describe('workflow selection (#678 AC-2 and AC-3)', () => {
    it('replaces selection per key and intersects the command-line filter', () => {
      const workflow = parseWorkflow(
        `version: 1
name: refinement
select:
  filter: { status: [Draft] }
  order: [number]
steps:
  tasks: { kind: plan-tasks }
`,
        'refinement.yaml',
      ).workflow!
      const configuration = parseConfiguration(
        `version: 1
name: local
defaults: { engine: codex }
select:
  filter: { has: [user story], assignee: rucka }
parallel: 3
`,
        'local.yaml',
      ).configuration!
      const selection = effectiveSelection(workflow.select, configuration.select, {
        has: ['team:cli'],
      })
      expect(configuration.parallel).toBe(3)
      expect(selection.order).toEqual(['number'])
      const card = { labels: ['user story', 'team:cli'], assignee: 'rucka', status: 'Ready' }
      expect(selection.accepts(card)).toBe(true)
      expect(selection.accepts({ ...card, labels: ['team:cli'] })).toBe(false)
      expect(selection.accepts({ ...card, labels: ['user story'] })).toBe(false)
    })

    it('ranks priority first and compares card numbers numerically', () => {
      const cards = [
        { id: '2', priority: 2 },
        { id: '34', priority: 1 },
        { id: '9', priority: 1 },
      ]
      expect(orderCards(cards, ['priority', 'number']).map(card => card.id)).toEqual([
        '9',
        '34',
        '2',
      ])
    })
  })
})

describe('factory card selection (#920 AC4 and AC7)', () => {
  const backlogCard = {
    id: '1',
    labels: ['urgent', 'risk:red'],
    status: 'Ready',
    cardType: 'story',
    ancestors: [
      { id: '10', type: 'epic' },
      { id: '100', type: 'initiative' },
    ],
    assignees: ['ann', 'sam'],
    priority: 2,
    dependenciesClosed: true,
    closed: false,
  }

  it.each([
    ['has', { has: ['other', 'urgent'] }, { labels: [] }],
    ['lacks', { lacks: ['blocked', 'duplicate'] }, { labels: ['duplicate'] }],
    ['status', { status: ['Ready'] }, { status: 'Draft' }],
    ['type', { type: ['story'] }, { cardType: 'bug' }],
    ['initiative', { initiative: ['100'] }, { ancestors: [{ id: '100', type: 'epic' }] }],
    ['epic', { epic: ['10'] }, { ancestors: [{ id: '10', type: 'initiative' }] }],
    ['root', { root: ['100'] }, { ancestors: [{ id: '10', type: 'epic' }] }],
    ['assignee', { assignee: ['sam'] }, { assignees: [] }],
    ['risk', { risk: ['red'] }, { labels: ['risk:yellow'] }],
    ['priority', { priority: [2] }, { priority: 3 }],
    [
      'closed-dependencies-only',
      { 'closed-dependencies-only': true },
      { dependenciesClosed: false },
    ],
  ] satisfies [string, FactoryCriterion, Partial<typeof backlogCard>][])(
    'evaluates %s and explains the mismatch',
    (name, criteria, mismatch) => {
      const { selected, excluded } = selectFactoryCards({ criteria }, [
        backlogCard,
        { ...backlogCard, ...mismatch, id: '2' },
      ])
      expect(selected.map(({ id }) => id)).toEqual(['1'])
      expect(excluded).toEqual([{ id: '2', reason: expect.stringContaining(name) }])
    },
  )

  it('combines nested AND, OR and NOT', () => {
    const { selected, excluded } = selectFactoryCards(
      {
        criteria: {
          and: [
            { or: [{ status: ['Ready'] }, { has: ['urgent'] }] },
            { not: { has: ['blocked'] } },
          ],
        },
      },
      [
        { id: '1', status: 'Ready', labels: [] },
        { id: '2', status: 'Draft', labels: ['urgent'] },
        { id: '3', status: 'Draft', labels: [] },
        { id: '4', status: 'Ready', labels: ['blocked'] },
      ],
    )
    expect(selected.map(({ id }) => id)).toEqual(['1', '2'])
    expect(excluded).toEqual([
      { id: '3', reason: expect.stringMatching(/Ready|urgent/) },
      { id: '4', reason: expect.stringContaining('blocked') },
    ])
  })

  it.each([
    ['NOT', { not: { type: ['bug'] } }, {}, /type/i],
    [
      'OR with a matching branch',
      { or: [{ status: ['Ready'] }, { type: ['bug'] }] },
      { factErrors: { type: 'tracker did not return a card type' } },
      /tracker did not return a card type/,
    ],
  ] satisfies [string, FactoryCriterion, { factErrors?: Record<string, string> }, RegExp][])(
    'excludes an unreadable fact under %s',
    (_, criteria, unreadable, reason) => {
      const { selected, excluded } = selectFactoryCards({ criteria }, [
        { id: '1', labels: [], status: 'Ready', cardType: 'story' },
        { id: '2', labels: [], status: 'Ready', ...unreadable },
      ])
      expect(selected.map(({ id }) => id)).toEqual(['1'])
      expect(excluded).toEqual([{ id: '2', reason: expect.stringMatching(reason) }])
    },
  )

  it.each([
    ['a match', { initiative: ['100'] }],
    ['an exclusion', { not: { initiative: ['100'] } }],
  ] satisfies [string, FactoryCriterion][])(
    'excludes a card whose initiative is unreadable under %s (R950-02)',
    (_, criteria) => {
      const card = {
        id: '1',
        ancestors: [{ id: '10', type: 'epic' }],
        factErrors: { initiative: 'initiatives are not issues' },
      }
      expect(selectFactoryCards({ criteria: { epic: ['10'] } }, [card]).selected).toEqual([card])
      expect(selectFactoryCards({ criteria }, [card])).toEqual({
        selected: [],
        excluded: [{ id: '1', reason: expect.stringMatching(/initiative unreadable.*not issues/) }],
      })
    },
  )

  it('excludes a card the tracker could not read even with no criteria', () => {
    const { selected, excluded } = selectFactoryCards({}, [
      { id: '1', labels: [] },
      { id: '2', error: 'tracker could not read card' },
    ])
    expect(selected.map(({ id }) => id)).toEqual(['1'])
    expect(excluded).toEqual([
      { id: '2', reason: expect.stringContaining('tracker could not read card') },
    ])
  })

  it('returns an empty selection when no card matches', () => {
    const { selected, excluded } = selectFactoryCards({ criteria: { status: ['Ready'] } }, [
      { id: '1', labels: [], status: 'Draft' },
    ])
    expect(selected).toEqual([])
    expect(excluded).toEqual([{ id: '1', reason: expect.stringContaining('Ready') }])
  })

  it('orders cards before applying the maximum and preserves the input order for ties', () => {
    const { selected, excluded } = selectFactoryCards({ order: ['priority'], maximum: 2 }, [
      { id: '2', labels: [], priority: 2 },
      { id: '34', labels: [], priority: 1 },
      { id: '9', labels: [], priority: 1 },
      { id: '8', labels: [], priority: 1 },
    ])
    expect(selected.map(({ id }) => id)).toEqual(['34', '9'])
    expect(excluded).toHaveLength(2)
    expect(excluded).toEqual(
      expect.arrayContaining([
        { id: '2', reason: expect.stringMatching(/maximum/i) },
        { id: '8', reason: expect.stringMatching(/maximum/i) },
      ]),
    )
  })

  const workflow = parseWorkflow(
    `version: 1
name: refinement
select:
  filter: { status: [Draft] }
  order: [created]
steps:
  tasks: { kind: plan-tasks }
`,
    'refinement.yaml',
  )
  const refs = { workflow: () => workflow, configuration: () => undefined }

  it('replaces factory criteria with line criteria and keeps both exclusions', () => {
    const factory = validateFactory(
      `criteria: { status: [In Progress] }
exclusions: { has: [blocked] }
lines:
  review:
    workflow: refinement
    on: manual
    criteria: { status: [Ready] }
    exclusions: { has: [duplicate] }
`,
      'factory.yaml',
      refs,
    )
    expect(factory.errors).toEqual([])
    if (factory.factory === undefined) throw new Error('Expected a valid factory')
    const { selected, excluded } = selectFactoryCards(
      factory.lines.review!.selection,
      [
        { id: '1', labels: [], status: 'In Progress' },
        { id: '2', labels: [], status: 'Ready' },
        { id: '3', labels: ['blocked'], status: 'Ready' },
        { id: '4', labels: ['duplicate'], status: 'Ready' },
      ],
      workflow.workflow!.select,
    )
    expect(selected.map(({ id }) => id)).toEqual(['2'])
    expect(excluded).toEqual([
      { id: '1', reason: expect.stringContaining('Ready') },
      { id: '3', reason: expect.stringContaining('blocked') },
      { id: '4', reason: expect.stringContaining('duplicate') },
    ])
  })

  it.each([
    ['filter', '{ filter: { status: [Ready] } }', ['4', '3']],
    ['order', '{ order: [number] }', ['1', '2']],
  ])(
    'applies the %s of the line configuration over the workflow (R950-03)',
    (_, select, expected) => {
      const configuration = parseConfiguration(
        `version: 1\nname: local\ndefaults: { engine: codex }\nselect: ${select}\n`,
        'local.yaml',
      )
      const factory = validateFactory(
        'lines:\n  review: { workflow: refinement, configuration: local, on: manual }\n',
        'factory.yaml',
        { ...refs, configuration: () => configuration },
      )
      expect(factory.errors).toEqual([])
      const { selected } = selectFactoryCards(factory.lines!.review!.selection, [
        { id: '1', labels: [], status: 'Draft', created: '2026-12-24' },
        { id: '2', labels: [], status: 'Draft', created: '2026-12-23' },
        { id: '3', labels: [], status: 'Ready', created: '2026-12-22' },
        { id: '4', labels: [], status: 'Ready', created: '2026-12-21' },
      ])
      expect(selected.map(({ id }) => id)).toEqual(expected)
    },
  )

  it('uses the workflow filter and order when the factory and line omit them', () => {
    const factory = validateFactory(
      'lines:\n  review: { workflow: refinement, on: manual }\n',
      'factory.yaml',
      refs,
    )
    expect(factory.errors).toEqual([])
    if (factory.factory === undefined) throw new Error('Expected a valid factory')
    const { selected, excluded } = selectFactoryCards(
      factory.lines.review!.selection,
      [
        { id: '1', labels: [], status: 'Draft', created: '2026-12-24' },
        { id: '2', labels: [], status: 'Draft', created: '2026-12-23' },
        { id: '3', labels: [], status: 'Ready', created: '2026-12-22' },
      ],
      workflow.workflow!.select,
    )
    expect(selected.map(({ id }) => id)).toEqual(['2', '1'])
    expect(excluded.map(({ id }) => id)).toEqual(['3'])
  })
})
