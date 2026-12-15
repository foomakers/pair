import { matches } from '.'
import { parseConfiguration } from '../configuration'
import { parseWorkflow } from '../grammar/parse'
import { effectiveSelection, orderCards } from './'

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
