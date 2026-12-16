import { validate } from '../validate'
import { planLabels } from './labels'

const run = (withYaml: string, extra = '') =>
  validate(
    `version: 1\nname: t\nsteps:\n  l: { kind: labels, ${extra}with: ${withYaml} }\n`,
    't.yaml',
    { skillExists: () => true, gateKeys: [], launchInputs: ['card'], isSafeText: () => true },
  ).errors

describe('#842 planLabels (AC-2, AC-3, AC-4)', () => {
  it('replaces a prefix and keeps other labels', () => {
    expect(planLabels(['risk:green', 'user story'], { replace: { risk: ['risk:red'] } })).toEqual({
      remove: ['risk:green'],
      add: ['risk:red'],
    })
  })

  it('is a no-op when the state holds, ignoring case; absent removal is no-op', () => {
    expect(
      planLabels(['Risk:Red'], { replace: { risk: ['risk:red'] }, remove: ['gone'], add: [] }),
    ).toEqual({ remove: [], add: [] })
  })

  it.each([
    ['add and remove', { add: ['a'], remove: ['A'] }, "'a' is in both add and remove"],
    ['value outside prefix', { replace: { risk: ['cost:red'] } }, 'outside its prefix'],
    [
      'add under replaced prefix',
      { add: ['risk:blue'], replace: { risk: ['risk:red'] } },
      'add and replace',
    ],
    [
      'duplicate prefix',
      { replace: { risk: ['risk:a'], Risk: ['risk:b'] } },
      'two replace entries',
    ],
  ])('reports conflict: %s', (_name, ops, text) => {
    const plan = planLabels([], ops)
    expect('conflicts' in plan && plan.conflicts.join()).toContain(text)
  })
})

describe('#842 labels validation (AC-1, AC-4)', () => {
  it('accepts valid operations and bound references', () => {
    expect(run('{ add: [a], replace: { risk: [risk:red] } }')).toEqual([])
    expect(
      run('{ replace: { risk: [c.risk] } }', 'inputs: { c.risk: string }, ').map(e => e.key),
    ).not.toContain('steps.l.with')
  })

  it('rejects a type mismatch naming the key', () => {
    expect(run('{ add: a }').map(e => e.key)).toContain('steps.l.with.add')
  })

  it('rejects literal conflicts as invalid-inputs', () => {
    expect(
      run('{ add: [a], remove: [a] }')
        .map(e => e.problem)
        .join(),
    ).toContain('invalid-inputs')
  })
})
