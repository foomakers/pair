import { eligibility } from './eligibility'

const open = (...assignees: string[]) => ({ closed: false, assignees })
const closed = (...assignees: string[]) => ({ closed: true, assignees })
const eligible = { outcome: 'eligible' }
const reassigned = (from: string[], to: string[]) => ({
  outcome: 'ineligible',
  fact: 'assignee',
  from,
  to,
})

describe('#917 eligibility: card facts at the start against the facts now', () => {
  it.each([
    ['unchanged', open('alice'), open('alice'), eligible],
    ['never assigned', open(), open(), eligible],
    ['the same login in another case', open('Alice'), open('alice'), eligible],
    ['a second person added', open('alice'), open('bob', 'alice'), eligible],
    ['closed by the run', closed('alice'), closed('alice'), eligible],
    ['closed', open('alice'), closed('alice'), { outcome: 'ineligible', fact: 'closed' }],
    ['another person', open('alice'), open('bob'), reassigned(['alice'], ['bob'])],
    ['assignee removed', open('alice'), open(), reassigned(['alice'], [])],
    [
      'one of two assignees removed',
      open('alice', 'bob'),
      open('bob'),
      reassigned(['alice', 'bob'], ['bob']),
    ],
    ['claimed by someone when unassigned', open(), open('bob'), reassigned([], ['bob'])],
  ])('AC1-AC3: %s', (_name, reference, now, expected) => {
    expect(eligibility(reference, now)).toEqual(expected)
  })

  it.each([
    ['tracker error', open('alice'), 'HTTP 502'],
    ['card missing', open('alice'), 'card 627 not found'],
  ])('AC4: %s is unknown with its cause', (_name, reference, error) => {
    expect(eligibility(reference, { error })).toEqual({ outcome: 'unknown', error })
  })

  it('AC4: without facts from the start the outcome is unknown, even on a closed card', () => {
    expect(eligibility(undefined, closed('bob'))).toEqual({
      outcome: 'unknown',
      error: expect.stringContaining('start'),
    })
  })

  it('business rule: a different status or label never makes the card ineligible', () => {
    const before = { ...open('alice'), status: 'Ready', labels: ['risk:green'] }
    const after = { ...open('alice'), status: 'Done', labels: [] }
    expect(eligibility(before, after)).toEqual(eligible)
  })
})
