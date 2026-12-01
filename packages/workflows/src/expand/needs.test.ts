import { expand } from '.'

const source = (name: string, steps: string) => ({
  file: `${name}.yaml`,
  text: `version: 1\nname: ${name}\nsteps:\n${steps}\n`,
})
const SHARED = source(
  'shared',
  '  first: { kind: generic, skill: x }\n  second: { kind: generic, skill: x, needs: [first] }\n  third: { kind: generic, skill: x, needs: [first] }',
)
const needsOf = (steps: readonly { id: string; needs?: readonly string[] }[]) =>
  Object.fromEntries(steps.map(step => [step.id, step.needs]))

describe('#705 AC-8 includes and needs', () => {
  it('prefixes included needs like their ids', () => {
    const root = source(
      'root',
      '  before: { kind: generic, skill: x }\n  fix: { kind: generic, uses: shared, needs: [before] }',
    )
    const result = expand(root, name => ({ shared: SHARED })[name])
    expect(result.errors).toEqual([])
    expect(needsOf(result.workflow?.steps ?? [])).toMatchObject({
      'fix/first': ['before'],
      'fix/second': ['fix/first'],
      'fix/third': ['fix/first'],
    })
  })

  it('gives the first included steps the caller needs, and leaves the rest as declared', () => {
    const root = source(
      'root',
      '  a: { kind: generic, skill: x }\n  b: { kind: generic, skill: x }\n  fix: { kind: generic, uses: shared, needs: [a] }',
    )
    const result = expand(root, name => ({ shared: SHARED })[name])
    expect(needsOf(result.workflow?.steps ?? [])['fix/first']).toEqual(['a'])
    expect(needsOf(result.workflow?.steps ?? [])['fix/second']).toEqual(['fix/first'])
  })

  it('lets needs naming the caller wait for all its expanded steps', () => {
    const root = source(
      'root',
      '  fix: { kind: generic, uses: shared }\n  after: { kind: generic, skill: x, needs: [fix] }',
    )
    const result = expand(root, name => ({ shared: SHARED })[name])
    expect(needsOf(result.workflow?.steps ?? [])['after']).toEqual(
      expect.arrayContaining(['fix/second', 'fix/third']),
    )
  })
})
