import { runSteps, type WorkflowHost } from '.'
import { start } from '../engine'
import { createMemoryFiles } from '../engine/memory-files'

const dir = '/runs/classify-713'
const head = 'a'.repeat(40)
const card = (labels: string[]) => ({ labels, boardStatus: 'Draft', body: '' })

// #713 AC-2: the host confirms exactly one risk label on the classification target.
describe('classification result confirmation', () => {
  it.each(
    (['card', 'pr'] as const).flatMap(target =>
      (
        [
          ['matching', ['risk:yellow', 'other'], true],
          ['absent', ['other'], false],
          ['wrong', ['risk:red'], false],
          ['multiple', ['risk:yellow', 'risk:red'], false],
          ['unrecognized extra', ['risk:yellow', 'risk:unknown'], false],
          ['duplicate', ['risk:yellow', 'risk:yellow'], false],
        ] as const
      ).map(([name, labels, valid]) => ({ target, name, labels, valid })),
    ),
  )('$name labels on $target target', async ({ target, labels, valid }) => {
    const files = createMemoryFiles()
    const launches: unknown[] = []
    const workflow = `version: 1\nname: classify\nsteps:\n${target === 'pr' ? '  implement: { kind: implement, state: none }\n' : ''}  classify: { kind: classify }\n`
    await start({ dir, files }, { text: workflow, file: 'classify.yaml' }, { card: '713' })
    const host: WorkflowHost = {
      files,
      style: 'instruction',
      isSafeText: () => true,
      async launch(step) {
        launches.push(step.inputs)
        const output =
          step.kind === 'implement'
            ? { status: 'ok', summary: 'Opened', branch: 'feature/US-713-test', pr: 42, head }
            : { status: 'ok', summary: 'Classified', tier: 'yellow' }
        return { final: `\`\`\`json\n${JSON.stringify(output)}\n\`\`\`` }
      },
      async readResultFacts(step) {
        if (step.kind === 'implement') return { head }
        // The other target has the opposite result, so checking it cannot pass by accident.
        return target === 'card'
          ? { card: card([...labels]), pr: { labels: ['risk:red'] } }
          : { card: card(['risk:red']), pr: { labels: [...labels] } }
      },
    }
    const result = await runSteps(host, dir)
    expect(launches.at(-1)).toMatchObject(
      target === 'pr' ? { card: '713', pr: 42 } : { card: '713' },
    )
    expect(result.run).toBe(valid ? 'done' : 'failed')
    if (!valid) expect(result.last?.reason).toBe('result-not-confirmed')
  })

  it.each(['missing reader', 'unavailable facts'] as const)('fails when %s', async unavailable => {
    const files = createMemoryFiles()
    await start(
      { dir, files },
      {
        file: 'classify.yaml',
        text: 'version: 1\nname: classify\nsteps:\n  classify: { kind: classify }\n',
      },
      { card: '713' },
    )
    const host: WorkflowHost = {
      files,
      style: 'instruction',
      isSafeText: () => true,
      async launch() {
        return { final: '```json\n{"status":"ok","summary":"Classified","tier":"yellow"}\n```' }
      },
      ...(unavailable === 'unavailable facts' && {
        async readResultFacts() {
          throw new Error('unavailable')
        },
      }),
    }
    const result = await runSteps(host, dir)
    expect(result.run).toBe('failed')
    expect(result.last?.reason).toBe('result-not-confirmed')
  })
})

it('#713 F5 uses the confirmed PR tier for risk conditions', async () => {
  const files = createMemoryFiles()
  const text = `version: 1
name: classify
steps:
  implement: { kind: implement, state: none }
  classify: { kind: classify }
  red-gate:
    kind: gate
    when: { has: [risk:red] }
    with: { gates: [quality-gate] }
`
  await start({ dir, files }, { text, file: 'classify.yaml' }, { card: '713' })
  const performed: string[] = []
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    card: async () => ({ labels: ['risk:yellow', 'release'] }),
    async launch(step) {
      const output =
        step.kind === 'implement'
          ? { status: 'ok', summary: 'Opened', branch: 'feature/US-713-test', pr: 42, head }
          : { status: 'ok', summary: 'Classified', tier: 'red' }
      return { final: ['```json', JSON.stringify(output), '```'].join('\n') }
    },
    async readResultFacts(step) {
      return step.kind === 'implement' ? { head } : { pr: { labels: ['risk:red'] } }
    },
    async perform(step) {
      performed.push(step.id)
      return { status: 'ok', summary: 'Passed' }
    },
  }
  expect((await runSteps(host, dir)).run).toBe('done')
  expect(performed).toEqual(['red-gate'])
})

it('#713 F4 rejects a downgrade from the existing PR tier', async () => {
  const files = createMemoryFiles()
  const text = `version: 1
name: classify
steps:
  implement: { kind: implement, state: none }
  classify: { kind: classify }
  red-gate:
    kind: gate
    when: { has: [risk:red] }
    with: { gates: [quality-gate] }
`
  await start({ dir, files }, { text, file: 'classify.yaml' }, { card: '713' })
  const performed: string[] = []
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    ...{ readPrRiskFloor: async () => 'red' },
    async launch(step) {
      const output =
        step.kind === 'implement'
          ? { status: 'ok', summary: 'Opened', branch: 'feature/US-713-test', pr: 42, head }
          : { status: 'ok', summary: 'Classified', tier: 'yellow' }
      return { final: ['```json', JSON.stringify(output), '```'].join('\n') }
    },
    async readResultFacts(step) {
      return step.kind === 'implement' ? { head } : { pr: { labels: ['risk:yellow'] } }
    },
    async perform(step) {
      performed.push(step.id)
      return { status: 'ok', summary: 'Passed' }
    },
  }
  const result = await runSteps(host, dir)
  expect(result.run).toBe('failed')
  expect(result.last?.reason).toBe('result-not-confirmed')
  expect(performed).toEqual([])
})

it('#713 F9 rejects a matching label outside the risk model', async () => {
  const files = createMemoryFiles()
  await start(
    { dir, files },
    {
      file: 'classify.yaml',
      text: 'version: 1\nname: classify\nsteps:\n  classify: { kind: classify }\n',
    },
    { card: '713' },
  )
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    async launch() {
      return { final: '```json\n{"status":"ok","summary":"Classified","tier":"orange"}\n```' }
    },
    async readResultFacts() {
      return { card: card(['risk:orange']) }
    },
  }
  expect((await runSteps(host, dir)).run).toBe('failed')
})

it('#713 F10 blocks and retries an unavailable PR floor read', async () => {
  const files = createMemoryFiles()
  const text =
    'version: 1\nname: classify\nsteps:\n  implement: { kind: implement, state: none }\n  classify: { kind: classify }\n'
  await start({ dir, files }, { text, file: 'classify.yaml' }, { card: '713' })
  let unavailable = true
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    async readPrRiskFloor() {
      if (unavailable) throw new Error('offline')
      return 'red'
    },
    async launch(step) {
      return {
        final:
          '```json\n' +
          JSON.stringify(
            step.kind === 'implement'
              ? { status: 'ok', summary: 'Opened', branch: 'feature/US-713-test', pr: 42, head }
              : { status: 'ok', summary: 'Classified', tier: 'red' },
          ) +
          '\n```',
      }
    },
    async readResultFacts(step) {
      return step.kind === 'implement' ? { head } : { pr: { labels: ['risk:red'] } }
    },
  }
  const first = await runSteps(host, dir)
  expect(first.run).toBe('parked')
  expect(first.last?.state).toBe('blocked')
  unavailable = false
  await start(
    { dir, files },
    { text, file: 'classify.yaml' },
    { card: '713', replay: { from: 'classify' } },
  )
  expect((await runSteps(host, dir)).run).toBe('done')
})

it('#713 F5 uses the tier after a changes-requested review continues', async () => {
  const files = createMemoryFiles()
  const text = `version: 1
name: classify
steps:
  implement: { kind: implement, state: none }
  review: { kind: review, escalate: { failed: continue } }
  red-gate: { kind: gate, when: { has: [risk:red] }, with: { gates: [quality-gate] } }
`
  await start({ dir, files }, { text, file: 'classify.yaml' }, { card: '713' })
  const performed: string[] = []
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    card: async () => ({ labels: ['risk:yellow'] }),
    readPrRiskFloor: async () => 'red',
    async launch(step) {
      const output =
        step.kind === 'implement'
          ? { status: 'ok', summary: 'Opened', branch: 'feature/US-713-test', pr: 42, head }
          : {
              status: 'failed',
              summary: 'Reviewed',
              verdict: 'changes-requested',
              reportPath: 'review.md',
              reviewedHead: head,
              findings: [
                { id: 'F1', severity: 'Major', title: 'Bug', blocking: true, origin: 'new' },
              ],
            }
      return { final: ['```json', JSON.stringify(output), '```'].join('\n') }
    },
    async readResultFacts() {
      return { head }
    },
    async perform(step) {
      performed.push(step.id)
      return { status: 'ok', summary: 'Passed' }
    },
  }
  expect((await runSteps(host, dir)).run).toBe('done')
  expect(performed).toEqual(['red-gate'])
})
it.each(['risk', 'exposure'])('#713 F5/F13 uses the reviewed tier for %s labels', async family => {
  const files = createMemoryFiles()
  const text = `version: 1
name: classify
steps:
  implement: { kind: implement, state: none }
  review: { kind: review }
  red-gate: { kind: gate, when: { has: [${family}:red] }, with: { gates: [quality-gate] } }
`
  await start({ dir, files }, { text, file: 'classify.yaml' }, { card: '713' })
  const performed: string[] = []
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    card: async () => ({ labels: [`${family}:yellow`], riskTagFamily: family }),
    riskTagFamily: () => family,
    readPrRiskFloor: async () => 'red',
    async launch(step) {
      const output =
        step.kind === 'implement'
          ? { status: 'ok', summary: 'Opened', branch: 'feature/US-713-test', pr: 42, head }
          : {
              status: 'ok',
              summary: 'Reviewed',
              verdict: 'approved',
              reportPath: 'review.md',
              reviewedHead: head,
              findings: [],
            }
      return { final: ['```json', JSON.stringify(output), '```'].join('\n') }
    },
    async readResultFacts() {
      return { head, riskTagFamily: family }
    },
    async perform(step) {
      performed.push(step.id)
      return { status: 'ok', summary: 'Passed' }
    },
  }
  expect((await runSteps(host, dir)).run).toBe('done')
  expect(performed).toEqual(['red-gate'])
})

it.each([
  ['no label condition', ''],
  [
    'ordinary label after review',
    '  release: { kind: gate, when: { has: [release] }, with: { gates: [quality-gate] } }\n',
  ],
  ['completed risk condition', ''],
  ['unreachable fix after approval', ''],
  ['declarative exit', ''],
  ['prompt exit', ''],
])('#713 F12 completes with %s when PR labels are unavailable', async (scenario, after) => {
  const files = createMemoryFiles()
  const text = ['unreachable fix after approval', 'declarative exit', 'prompt exit'].includes(
    scenario,
  )
    ? `version: 1
name: quick
steps:
  implement: { kind: implement, state: none }
  review-rounds:
    kind: loop
    max: 2
    until: ${scenario === 'declarative exit' ? '{ step: review, max: 2, on-max: fail, condition: [{ when: { output: verdict, equals: approved }, do: complete }] }' : scenario === 'prompt exit' ? '{ step: review, max: 2, on-max: fail, condition: [{ prompt: Is it approved?, do: complete }] }' : 'review'}
    steps:
      review: { kind: review }
      fix: { kind: fix, when: { has: [risk:red] } }
`
    : `version: 1
name: quick
steps:
  implement: { kind: implement, state: none }
  ${scenario === 'completed risk condition' ? 'prior: { kind: gate, when: { has: [risk:yellow] }, with: { gates: [quality-gate] } }\n  ' : ''}review: { kind: review }
${after}`
  await start({ dir, files }, { text, file: 'quick.yaml' }, { card: '713' })
  let cardReads = 0
  let promptCalls = 0
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    card: async () => {
      cardReads++
      return { labels: ['risk:yellow', 'release'] }
    },
    perform: async () => ({ status: 'ok', summary: 'Passed' }),
    async readPrRiskFloor() {
      throw new Error('offline')
    },
    async launch(step) {
      if (step.kind === 'generic') {
        promptCalls++
        return { final: '```json\n{"status":"ok","summary":"true"}\n```' }
      }
      const output =
        step.kind === 'implement'
          ? { status: 'ok', summary: 'Opened', branch: 'feature/US-713-test', pr: 42, head }
          : {
              status: 'ok',
              summary: 'Reviewed',
              verdict: 'approved',
              reportPath: 'review.md',
              reviewedHead: head,
              findings: [],
            }
      return { final: ['```json', JSON.stringify(output), '```'].join('\n') }
    },
    async readResultFacts() {
      return { head }
    },
  }
  expect((await runSteps(host, dir)).run).toBe('done')
  if (scenario === 'ordinary label after review') expect(cardReads).toBe(1)
  if (scenario === 'prompt exit') expect(promptCalls).toBe(1)
})

it.each([
  [
    'unreachable risk',
    {
      childLabel: 'risk:red',
      fallbackGuard: '',
      online: false,
      expected: 'done',
      performed: ['fallback'],
    },
  ],
  [
    'ordinary guard',
    {
      childLabel: 'release',
      fallbackGuard: '',
      online: false,
      expected: 'done',
      performed: ['fallback'],
    },
  ],
  [
    'reachable risk',
    {
      childLabel: 'risk:red',
      fallbackGuard: 'when: { has: [risk:red] },',
      online: true,
      expected: 'done',
      performed: ['fallback'],
    },
  ],
  [
    'unavailable reachable risk',
    {
      childLabel: 'risk:red',
      fallbackGuard: 'when: { has: [risk:red] },',
      online: false,
      expected: 'parked',
      performed: [],
    },
  ],
  [
    'stopped loop with a later risk guard',
    {
      childLabel: 'risk:red',
      fallbackGuard: 'when: { has: [risk:red] },',
      online: false,
      expected: 'parked',
      performed: [],
      stop: true,
    },
  ],
])(
  '#713 F12 escalation handles %s',
  async (_, { childLabel, fallbackGuard, online, expected, performed, stop }) => {
    const files = createMemoryFiles()
    const text = `version: 1
name: quick
steps:
  implement: { kind: implement, state: none }
  rounds:
    kind: loop
    max: 2
    until: { step: review, max: 2, on-max: fail, condition: [{ prompt: Escalate?, do: escalate }] }
    escalate: { exhausted: ${stop ? 'stop' : 'continue'} }
    steps:
      review: { kind: review }
      fix: { kind: fix, when: { has: [${childLabel}] } }
  fallback: { kind: gate, ${fallbackGuard} with: { gates: [quality-gate] } }
`
    await start({ dir, files }, { text, file: 'quick.yaml' }, { card: '713' })
    const actual: string[] = []
    let riskReads = 0
    const host: WorkflowHost = {
      files,
      style: 'instruction',
      isSafeText: () => true,
      card: async () => ({ labels: ['release'] }),
      readPrRiskFloor: async () => {
        riskReads++
        if (!online) throw new Error('offline')
        return 'red'
      },
      perform: async step => {
        actual.push(step.id)
        return { status: 'ok', summary: 'Passed' }
      },
      launch: async step => ({
        final: `\`\`\`json\n${JSON.stringify(
          step.kind === 'generic'
            ? { status: 'ok', summary: 'true' }
            : step.kind === 'implement'
              ? { status: 'ok', summary: 'Opened', branch: 'feature/US-713-test', pr: 42, head }
              : {
                  status: 'ok',
                  summary: 'Reviewed',
                  verdict: 'approved',
                  reportPath: 'review.md',
                  reviewedHead: head,
                  findings: [],
                },
        )}\n\`\`\``,
      }),
      readResultFacts: async () => ({ head }),
    }
    expect((await runSteps(host, dir)).run).toBe(expected)
    expect(actual).toEqual(performed)
    if (stop) expect(riskReads).toBe(0)
  },
)
