import { blockedBy, startable } from './ready'

const cards = [
  { id: '1', prerequisites: [] },
  { id: '2', prerequisites: ['1'] },
  { id: '3', prerequisites: ['9'] },
  { id: '4', prerequisites: [] },
]

describe('workflow scheduling (#849 AC-4)', () => {
  it('blocks on selected prerequisites only', () => {
    const selected = new Set(cards.map(c => c.id))
    expect(blockedBy(cards[1]!, selected, () => false)).toEqual(['1'])
    expect(blockedBy(cards[1]!, selected, id => id === '1')).toEqual([])
    expect(blockedBy(cards[2]!, selected, () => false)).toEqual([])
  })

  it('starts unblocked cards in order up to the limit', () => {
    const state = { settled: () => false, completed: () => false, running: 0, limit: 2 }
    expect(startable(cards, state).map(c => c.id)).toEqual(['1', '3'])
    expect(startable(cards, { ...state, running: 2 })).toEqual([])
  })

  it('releases a card once its blocker completes and skips settled ones', () => {
    const state = {
      settled: (id: string) => id === '1',
      completed: (id: string) => id === '1',
      running: 0,
      limit: 9,
    }
    expect(startable(cards, state).map(c => c.id)).toEqual(['2', '3', '4'])
  })
})
