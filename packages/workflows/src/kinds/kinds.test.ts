import { interactiveOf, kindByName, readGateRegistry, skillForStep } from '.'
import { violations } from '../schema'
import { validate } from '../validate'

describe('brainstorm kind (#703 AC-1)', () => {
  const check = (extra = '') =>
    validate(
      `version: 1\nname: discovery\nsteps:\n  brainstorm: { kind: brainstorm${extra} }\n`,
      'discovery.yaml',
      {
        skillExists: () => true,
        gateKeys: [],
        launchInputs: ['card'],
        isSafeText: () => true,
      },
    )

  it('validates with the brainstorm skill and interactive defaults', () => {
    const { workflow, errors } = check()
    expect(errors).toEqual([])
    const step = workflow!.steps[0]!
    expect(skillForStep(step, () => undefined)).toBe('pair-process-brainstorm')
    expect(interactiveOf(step)).toBe(true)
  })

  it('refuses interactive: false', () => {
    const { errors } = check(', interactive: false')
    expect(errors.some(error => error.key.includes('interactive'))).toBe(true)
  })
})

describe('kind `with` options (AC-5)', () => {
  it.each([
    ['implement', {}],
    ['review', { blocking: 'Major' }],
    ['review', { publication: 'never' }],
    ['review', { publication: 'first-and-approved' }],
    ['generic', { anything: { nested: [1, 2] } }],
  ] as const)('%s accepts %j', (kind, options) => {
    expect(violations(kindByName[kind].with, options)).toEqual([])
  })

  it.each([
    ['implement', { gates: ['quality-gate'] }, "unknown key 'gates'"],
    ['review', { floor: 'Major' }, "unknown key 'floor'"],
    ['review', { publication: 'sometimes' }, 'unknown value "sometimes"'],
    ['review', { blocking: 'Trivial' }, 'unknown value "Trivial"'],
  ] as const)('%s refuses %j', (kind, options, problem) => {
    expect(violations(kindByName[kind].with, options).map(found => found.problem)).toEqual([
      problem,
    ])
  })
})

describe('kind contracts (AC-4, design §3)', () => {
  it('declares classification for a card and optional PR, with no default skill or fixed outputs (#835 AC-2)', () => {
    const kind = kindByName['classify']
    expect(kind.defaultSkill).toBeUndefined()
    expect(kind.inputs.required).toEqual(['card'])
    expect(violations(kind.inputs, { card: '713' })).toEqual([])
    expect(violations(kind.inputs, { card: '713', pr: 42 })).toEqual([])
    expect(kind.outputs.required).toBeUndefined()
  })
  it('names the pair skill of each typed kind, and none for generic', () => {
    expect(kindByName.implement.defaultSkill).toBe('pair-process-implement')
    expect(kindByName.review.defaultSkill).toBe('pair-process-review')
    expect(kindByName.generic.defaultSkill).toBeUndefined()
  })

  it('defaults review to fresh context (#698 AC-1)', () => {
    expect(kindByName.review.defaultContext).toBe('fresh')
  })

  it.each(Object.values(kindByName).filter(kind => kind.name !== 'review'))(
    'defaults $name to handoff context (#698 AC-2)',
    kind => {
      expect(kind.defaultContext).toBe('handoff')
    },
  )

  it.each([
    ['implement', ['card'], ['branch', 'pr', 'head']],
    ['review', ['card', 'pr', 'head'], ['verdict', 'reportPath', 'reviewedHead', 'findings']],
    ['generic', [], []],
  ] as const)('%s receives %j and returns %j', (kind, inputs, outputs) => {
    expect(kindByName[kind].inputs.required ?? []).toEqual(inputs)
    expect(kindByName[kind].outputs.required ?? []).toEqual(outputs)
  })
})

describe('readGateRegistry', () => {
  const table = (header: string, rows: string[]) =>
    [
      '## Quality Gates',
      '',
      '### Custom Gate Registry',
      '',
      header,
      '| --- |',
      ...rows,
      '',
      '## Next',
    ].join('\n')

  it('maps each key to its command', () => {
    const text = table('| Order | Key | Gate | Command | Required |', [
      '| 1 | quality-gate | Quality Gate | `pnpm quality-gate` | Yes |',
      '| 2 | smoke-tests | Smoke tests | `pnpm smoke-tests` | Yes |',
    ])
    expect(readGateRegistry(text)).toEqual({
      'quality-gate': 'pnpm quality-gate',
      'smoke-tests': 'pnpm smoke-tests',
    })
  })

  it('ignores the Target column: the key still maps to its command', () => {
    const text = table('| Order | Key | Gate | Command | Target |', [
      '| 1 | gate-pr | PR | `pnpm gate:pr` | pr |',
    ])
    expect(readGateRegistry(text)).toEqual({ 'gate-pr': 'pnpm gate:pr' })
  })

  it('reads the registry table only: not the prose around it, not the table of the next section', () => {
    const text = [
      '### Custom Gate Registry',
      '',
      'Gate 2 runs a subset in CI | see the list.',
      '',
      '| Order | Key | Gate | Command |',
      '| --- | --- | --- | --- |',
      '| 1 | quality-gate | Quality Gate | `pnpm quality-gate` |',
      '',
      '## Merge Strategy',
      '',
      '| Order | Key | Gate | Command |',
      '| --- | --- | --- | --- |',
      '| 1 | not-a-gate | Other | `other` |',
    ].join('\n')
    expect(readGateRegistry(text)).toEqual({ 'quality-gate': 'pnpm quality-gate' })
  })

  it.each([
    [
      'a table with no Key column',
      table('| Order | Gate | Command |', ['| 1 | Quality Gate | `pnpm quality-gate` |']),
    ],
    [
      'a registry declared empty',
      '### Custom Gate Registry\n\nNo custom quality gates configured.\n',
    ],
    ['no registry section', '## Quality Gates\n'],
  ])('has no keys for %s', (_name, text) => {
    expect(readGateRegistry(text)).toEqual({})
  })
})
