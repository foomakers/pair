import { validate } from '../validate'
import { edgeLines, loadScenario, simulate } from '.'

const deps = {
  skillExists: () => true,
  gateKeys: [],
  launchInputs: ['card'],
  isSafeText: () => true,
}
const plan = (text: string) => {
  const result = validate(text, 'w.yaml', deps)
  if (result.workflow === undefined) throw new Error(JSON.stringify(result.errors))
  return result
}

const ROUTED = `version: 1
name: w
steps:
  size:
    kind: classify
    skill: s
    outputs:
      type: object
      required: [size]
      properties:
        size: { type: string, enum: [small, large] }
  fast: { kind: classify, skill: s, outputs: { type: object, properties: { v: { type: string } } }, when: { output: size.size, is: small } }
  standard: { kind: classify, skill: s, outputs: { type: object, properties: { v: { type: string } } }, when: { output: size.size, is: large } }
  guarded: { kind: classify, skill: s, outputs: { type: object, properties: { v: { type: string } } }, when: { not: { output: size.size, is: small } } }
`

const verdicts = async (text: string, mocks: Record<string, unknown>) => {
  const out = await simulate(plan(text).workflow!, mocks)
  return out.errors ?? Object.fromEntries(out.steps.map(s => [s.id, s.verdict]))
}

describe('simulate', () => {
  it.each([
    ['fast', { size: { size: 'small' } }, 'run', 'skipped', 'skipped'],
    ['standard', { size: { size: 'large' } }, 'skipped', 'run', 'run'],
  ])('activates the %s path the mocks dictate (AC-3, AC-8)', async (_, mocks, ...rest) => {
    const [fast, standard, guarded] = rest
    expect(await verdicts(ROUTED, mocks)).toEqual({ size: 'run', fast, standard, guarded })
  })

  it('names the deciding value of a skip (AC-3)', async () => {
    const out = await simulate(plan(ROUTED).workflow!, { size: { size: 'large' } })
    expect(out.steps?.find(s => s.id === 'fast')?.reason).toContain('size.size is "large"')
  })

  it('leaves every conditional step unknown without a mock, even under negation (AC-5)', async () => {
    expect(await verdicts(ROUTED, {})).toEqual({
      size: 'run',
      fast: 'unknown',
      standard: 'unknown',
      guarded: 'unknown',
    })
  })

  it('treats a card condition as unknown (AC-5)', async () => {
    const text =
      'version: 1\nname: w\nsteps:\n  a: { kind: classify, skill: s, outputs: { type: object, properties: { v: { type: string } } }, when: { has: [risk:red] } }\n'
    expect(await verdicts(text, {})).toEqual({ a: 'unknown' })
  })

  it('names step and field of a mock that breaks its schema, and simulates nothing (AC-4)', async () => {
    expect(await verdicts(ROUTED, { size: { size: 'huge' } })).toEqual([
      expect.stringMatching(/^mock for 'size': size: /),
    ])
  })

  it('refuses a mock for an unknown step (rule)', async () => {
    expect(await verdicts(ROUTED, { nope: {} })).toEqual(["mock for unknown step 'nope'"])
  })

  it('refuses an unreadable or non-object scenario (edge)', () => {
    expect(loadScenario('{nope')).toHaveProperty('errors')
    expect(loadScenario('[]')).toHaveProperty('errors')
    expect(loadScenario('{}')).toEqual({ mocks: {} })
  })

  describe('loop mocks (AC-6)', () => {
    const LOOP = `version: 1
name: w
steps:
  rounds:
    kind: loop
    until: check
    max: 2
    on-max: fail
    steps:
      work:
        kind: classify
        skill: s
        outputs:
          type: object
          required: [done]
          properties:
            done: { type: boolean }
      check: { kind: classify, skill: s, outputs: { type: object, properties: { v: { type: string } } } }
  after: { kind: classify, skill: s, outputs: { type: object, properties: { v: { type: string } } }, when: { output: rounds/work.done, is: true } }
`
    it('exposes the last round to consumers', async () => {
      const out = await simulate(plan(LOOP).workflow!, {
        'rounds/work': [{ done: false }, { done: true }],
      })
      expect(out.steps?.find(s => s.id === 'rounds/work')?.rounds).toBe(2)
      expect(out.steps?.find(s => s.id === 'after')?.verdict).toBe('run')
    })

    it('ends at the last element of a shorter array', async () => {
      const out = await simulate(plan(LOOP).workflow!, { 'rounds/work': [{ done: false }] })
      expect(out.steps?.find(s => s.id === 'after')?.verdict).toBe('skipped')
    })

    it('refuses more rounds than the maximum', async () => {
      const mock = [{ done: false }, { done: false }, { done: true }]
      expect(await verdicts(LOOP, { 'rounds/work': mock })).toEqual([
        "mock for 'rounds/work': 3 rounds, the loop runs at most 2",
      ])
    })
  })

  it('shows every edge with its source (AC-2)', () => {
    expect(edgeLines(plan(ROUTED).edges!)).toContain('size -> fast (inferred)')
  })
})

describe('dry-run validation (AC-1)', () => {
  it('reports every error at once, none launched', () => {
    const bad = `version: 1
name: w
steps:
  a: { kind: classify, skill: s, outputs: { type: object, properties: { v: { type: string } } }, when: { output: ghost.x, is: 1 } }
  b: { kind: classify, skill: s, outputs: { type: object, properties: { v: { type: string } } }, when: { output: phantom.y, is: 1 } }
`
    expect(validate(bad, 'w.yaml', deps).errors.length).toBeGreaterThan(1)
  })
})
