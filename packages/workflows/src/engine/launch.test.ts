import { next, record, start, type RunDirectory } from '.'
import { buildMessage } from '../dispatch'
import { kindByName } from '../kinds'
import { createMemoryFiles } from './memory-files'
import { validate } from '../validate'

const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
    with:
      gates: [quality-gate]
  review:
    kind: review
`
const SOURCE = { text: QUICK, file: 'workflows/quick.yaml' }
const DIR = '/main/.pair/working/runs/quick-627'
const HEAD = 'a'.repeat(40)
const IMPLEMENTED = {
  status: 'ok',
  summary: 'PR opened',
  branch: 'feature/US-627-x',
  pr: 12,
  head: HEAD,
}
const REVIEWED = {
  status: 'ok',
  summary: 'approved',
  verdict: 'approved',
  reportPath: '.pair/working/reviews/report.md',
  reviewedHead: HEAD,
  findings: [],
}

function open(): RunDirectory & { files: ReturnType<typeof createMemoryFiles> } {
  return { files: createMemoryFiles(), dir: DIR }
}

describe('engine: step context (#698 AC-1/AC-2/AC-6)', () => {
  const earlier = '## Implementation notes\n\n- The checklist is ready.'
  const latest = '## Review notes\n\n- Keep the current test.'

  it.each([
    ['default', '', undefined],
    ['handoff', '\n    context: handoff', earlier],
  ])('preserves review inputs with %s context', async (_mode, context, handoff) => {
    const run = open()
    const text = QUICK.replace('kind: review', `kind: review${context}`)
    await start(run, { ...SOURCE, text }, { card: '627' })
    await next(run)
    await record(run, 'implement', { ...IMPLEMENTED, handoff: earlier })

    const [review] = (await next(run)).ready
    expect(review).toMatchObject({ id: 'review', inputs: { card: '627', pr: 12, head: HEAD } })
    if (handoff === undefined) expect(review).not.toHaveProperty('handoff')
    else expect(review).toHaveProperty('handoff', handoff)
  })

  it.each([
    ['default', '', latest, latest],
    ['fresh', '\n    context: fresh', latest, undefined],
    ['missing', '', undefined, undefined],
    ['empty', '', '', undefined],
  ])(
    'uses the last executed step with %s context or handoff',
    async (_case, context, saved, expected) => {
      const run = open()
      const text = `${QUICK}  skipped:
    kind: generic
    skill: my-skill
    when: { output: review.verdict, is: [changes-requested] }
  notes:
    kind: generic
    skill: my-skill${context}
`
      await start(run, { ...SOURCE, text }, { card: '627' })
      await next(run)
      await record(run, 'implement', { ...IMPLEMENTED, handoff: earlier })
      await next(run)
      await record(run, 'review', saved === undefined ? REVIEWED : { ...REVIEWED, handoff: saved })

      const [notes] = (await next(run)).ready
      expect(notes).toMatchObject({ id: 'notes', inputs: { card: '627', pr: 12, head: HEAD } })
      if (expected === undefined) expect(notes).not.toHaveProperty('handoff')
      else expect(notes).toHaveProperty('handoff', expected)
    },
  )

  it('launches a literal before-prompt from YAML', async () => {
    const run = open()
    const prompt = 'Document ${card} literally.'
    const text = QUICK.replace(
      'kind: implement',
      `kind: implement\n    prompt: { text: ${JSON.stringify(prompt)}, at: before }`,
    )
    await start(run, { ...SOURCE, text }, { card: '627' })

    const [step] = (await next(run)).ready
    if (step === undefined) throw new Error('expected implement launch')
    const message = buildMessage(step, kindByName.implement, {
      style: 'slash',
      isSafeText: () => true,
    })
    expect(message.split('/pair-process-implement')[0]).toContain(prompt)
  })
})

describe('interactive launches (#696 AC-2)', () => {
  it('hands the host an interactive step', async () => {
    const run = open()
    const text = QUICK.replace('kind: implement\n', 'kind: implement\n    interactive: true\n')
    await start(run, { ...SOURCE, text }, { card: '627' })

    expect((await next(run)).ready[0]).toMatchObject({ id: 'implement', interactive: true })
  })
})

describe('skill-args', () => {
  // #674 AC-7: args are safe text, rejected before launch otherwise, and passed to the skill.
  const deps = {
    skillExists: () => true,
    gateKeys: ['quality-gate'],
    launchInputs: ['card'],
    isSafeText: (text: string) => !text.includes('`') && !text.includes('\n'),
  }
  const workflow = (step: string, name = 'args') =>
    `version: 1\nname: ${name}\nsteps:\n  work: { ${step} }\n`
  const check = (step: string) => validate(workflow(step), 'args.yaml', deps)
  const agent = 'kind: generic, skill: vendor:example'

  describe('#674 AC-7 skill arguments', () => {
    it('accepts text arguments independently of kind options', () => {
      expect(check(`${agent}, args: { spec: docs/spec.md, mode: strict }`).errors).toEqual([])
    })

    it('accepts a step without arguments', () => {
      expect(check(agent).errors).toEqual([])
    })

    it.each([
      ['unsafe text', `${agent}, args: { mode: "a\`b" }`],
      ['non-text value', `${agent}, args: { mode: 42 }`],
      ['non-map', `${agent}, args: [strict]`],
      ['host kind', 'kind: gate, with: { gates: [quality-gate] }, args: { mode: strict }'],
    ])('rejects %s as an args error before launch', (_case, step) => {
      const result = check(step)
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: expect.stringMatching(/args/),
            problem: expect.not.stringMatching(/unknown|not allowed.*key/i),
          }),
        ]),
      )
      expect(result.workflow).toBeUndefined()
    })

    it('rejects args on a workflow include before launch', () => {
      const include = 'kind: generic, uses: shared'
      const includeDeps = {
        ...deps,
        skillExists: (name: string) => name === 'vendor:example',
        resolveWorkflow: (name: string) =>
          name === 'shared' ? { file: 'shared.yaml', text: workflow(agent, name) } : undefined,
      }
      expect(validate(workflow(include), 'args.yaml', includeDeps).errors).toEqual([])

      const result = validate(
        workflow(`${include}, args: { mode: strict }`),
        'args.yaml',
        includeDeps,
      )
      expect(result.errors).toMatchObject([
        { key: 'steps.work.args', problem: expect.stringMatching(/include/i) },
      ])
      expect(result.workflow).toBeUndefined()
    })

    it('passes each pair through the engine and composes each invocation style', async () => {
      const run = { files: createMemoryFiles(), dir: '/runs/args' }
      const text = workflow(`${agent}, args: { spec: docs/spec.md, mode: strict }`)
      expect(await start(run, { text, file: 'args.yaml' }, { card: '674' })).toMatchObject({
        status: 'started',
      })
      const launch = (await next(run)).ready[0]!
      expect(launch).toMatchObject({
        uses: 'vendor:example',
        args: { spec: 'docs/spec.md', mode: 'strict' },
      })
      const slash = buildMessage(launch, kindByName.generic, { style: 'slash', ...deps })
      const instruction = buildMessage(launch, kindByName.generic, {
        style: 'instruction',
        ...deps,
      })
      expect(slash.split('\n')[0]).toBe('/vendor:example spec=docs/spec.md mode=strict')
      expect(instruction.split('\n')[0]).toBe(
        'Run the vendor:example skill. Arguments: spec=docs/spec.md mode=strict',
      )
    })
    it.each(['slash', 'instruction'] as const)(
      'preserves argument boundaries around embedded key=value text in the %s invocation',
      style => {
        const message = (args: Record<string, string>) =>
          buildMessage(
            {
              id: 'work',
              kind: 'generic',
              uses: 'vendor:example',
              with: {},
              inputs: {},
              attempt: 1,
              args,
            },
            kindByName.generic,
            { style, ...deps },
          )
        const firstValue = message({ query: 'compare mode=preview', mode: 'strict' })
        const secondValue = message({ query: 'compare', mode: 'preview mode=strict' })

        expect(firstValue).toContain('compare mode=preview')
        expect(secondValue).toContain('preview mode=strict')
        expect(firstValue).not.toBe(secondValue)
      },
    )
  })
})
