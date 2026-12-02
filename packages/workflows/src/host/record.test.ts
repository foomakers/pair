import { runSteps, type StepEvent, type WorkflowHost } from '.'
import { next, start, type StepLaunch } from '../engine'
import { createMemoryFiles } from '../engine/memory-files'
import { cardStateOf } from '../grammar'
const DIR = '/main/.pair/working/runs/quick-627'
const HEAD = 'a'.repeat(40)
const fenced = (value: unknown) => `Done.\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
const IMPLEMENTED = fenced({
  status: 'ok',
  summary: 'PR opened',
  branch: 'feature/US-627-x',
  pr: 12,
  head: HEAD,
})

const telemetryOf = (host: WorkflowHost) =>
  host.files
    .readFileSync(`${DIR}/telemetry.jsonl`)
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line))

it('#700 AC-3 records open, resolved and new findings for each review round', async () => {
  const text = `version: 1
name: quick
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 2
    on-max: fail
    steps:
      review: { kind: review }
      fix: { kind: fix }
`
  const finding = (id: string, origin: string) => ({
    id,
    severity: 'Major',
    title: id,
    blocking: true,
    origin,
  })
  let reviews = 0
  let firstState: unknown
  const { host } = fakeHost({
    'pair-process-implement': () => IMPLEMENTED,
    'pair-process-review': () =>
      fenced({
        status: 'failed',
        summary: 'gaps',
        verdict: 'changes-requested',
        reportPath: '.pair/working/reviews/report.md',
        reviewedHead: HEAD,
        findings:
          ++reviews === 1
            ? [finding('a', 'new'), finding('b', 'new')]
            : [finding('b', 'carried'), finding('c', 'new')],
      }),
    'pair-process-fix': () => {
      firstState ??= JSON.parse(host.files.readFileSync(`${DIR}/state.json`)).steps['rounds/review']
      return fenced({ status: 'ok', summary: 'fixed', head: HEAD, resolutions: [] })
    },
  })
  await start({ files: host.files, dir: DIR }, { text, file: 'quick.yaml' }, { card: '627' })
  await runSteps(host, DIR, { host: 'pair-run', settings: () => ({ engine: 'claude' }) })
  const secondState = JSON.parse(host.files.readFileSync(`${DIR}/state.json`)).steps[
    'rounds/review'
  ]
  const reviewRecords = telemetryOf(host).filter(record => record.step === 'rounds/review')
  const firstCounts = { open: 2, resolved: 0, new: 2 }
  const secondCounts = { open: 2, resolved: 1, new: 1 }
  expect.soft(firstState).toMatchObject({ round: 1, findingCounts: firstCounts })
  expect.soft(secondState).toMatchObject({ round: 2, findingCounts: secondCounts })
  expect(reviewRecords).toMatchObject([
    { round: 1, findingCounts: firstCounts },
    { round: 2, findingCounts: secondCounts },
  ])
})

type FakeSkill = (step: StepLaunch, message: string) => string | undefined | Promise<never>

/** A host whose "agents" are functions: one fake skill per skill name. */
function fakeHost(skills: Record<string, FakeSkill>) {
  const events: StepEvent[] = []
  const launched: { step: string; message: string }[] = []
  const host: WorkflowHost = {
    files: createMemoryFiles(),
    style: 'slash',
    isSafeText: text => !text.includes('`') && !text.includes('\n'),
    launch: async (step, message) => {
      launched.push({ step: step.id, message })
      const final = await (skills[step.uses] as FakeSkill)(step, message)
      return final === undefined
        ? {
            fault: {
              kind: 'crash',
              detail: 'engine exited',
              exitCode: 1,
              signal: null,
              elapsedMs: 9,
              stderrTail: [],
            },
          }
        : { final }
    },
    report: event => void events.push(event),
  }
  return { host, events, launched }
}

const statesOf = (host: WorkflowHost) =>
  Object.fromEntries(
    Object.entries(
      (
        JSON.parse(host.files.readFileSync(`${DIR}/state.json`)) as {
          steps: Record<string, { state: string }>
        }
      ).steps,
    ).map(([id, step]) => [id, step.state]),
  )

it('judges a custom loop condition with the observed step engine and resumes after a grant', async () => {
  const files = createMemoryFiles()
  const run = { dir: DIR, files }
  const source = {
    file: 'quick.yaml',
    text: `version: 1
name: quick
steps:
  rounds:
    kind: loop
    until:
      step: scan
      condition:
        - prompt: Is the work stalled?
          do: escalate
      max: 4
      on-max: fail
    steps:
      scan: { kind: generic, skill: scan }
`,
  }
  const launches: string[] = []
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    launch: async (step, message) => {
      expect(step.id).toBe('rounds/scan')
      if (message.includes('Is the work stalled?')) {
        expect(message).toContain('"round":1')
        launches.push('condition')
        return { final: fenced({ status: 'ok', summary: 'true' }) }
      }
      launches.push('scan')
      return { final: fenced({ status: 'ok', summary: 'scanned' }) }
    },
  }
  await start(run, source, { card: '627' })
  expect((await runSteps(host, DIR)).run).toBe('parked')
  expect(launches).toEqual(['scan', 'condition'])
  await start(run, source, { card: '627', moreRounds: 1 })
  expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/scan', round: 2 })
})

it.each(['primary credits', 'condition credits', 'condition crash'])(
  'pauses the loop and retries the same round after %s',
  async faultCase => {
    const conditionFault = faultCase.startsWith('condition')
    const creditFault = faultCase.endsWith('credits')
    const files = createMemoryFiles()
    const run = { dir: DIR, files }
    const source = {
      file: 'credits.yaml',
      text: `version: 1
name: credits
steps:
  rounds:
    kind: loop
    until:
      step: scan
      condition:
        - prompt: Check the result
          do: complete
      max: 2
      on-max: escalate
    steps:
      scan: { kind: generic, skill: scan, retries: 2, escalate: { blocked: continue } }
`,
    }
    let funded = false
    const launch = vi.fn<WorkflowHost['launch']>(async (_step, message) => {
      if (funded || (conditionFault && !message.includes('Check the result')))
        return {
          final: fenced({
            status: 'ok',
            summary: message.includes('Check the result') ? 'true' : 'scanned',
          }),
        }
      return {
        fault: {
          kind: 'crash',
          detail: creditFault
            ? 'terminal event: Your workspace is out of credits. Add credits to continue.'
            : 'condition engine exited unexpectedly',
          exitCode: 1,
          signal: null,
          elapsedMs: 1,
          stderrTail: [],
        },
      }
    })
    const host: WorkflowHost = { files, launch, style: 'instruction', isSafeText: () => true }
    await start(run, source, { card: '627' })
    expect(await runSteps(host, DIR)).toMatchObject({
      run: 'parked',
      last: {
        state: 'blocked',
        reason: creditFault ? 'engine-credits-exhausted' : 'loop-condition-fault',
      },
    })
    expect(launch).toHaveBeenCalledTimes(conditionFault ? 2 : 1)
    expect(statesOf(host)['rounds/scan']).toBe('blocked')
    funded = true
    await start(run, source, { card: '627' })
    const resumed = await runSteps(host, DIR)
    expect(resumed.run).toBe('done')
    expect(resumed.faults?.[0]?.attempts).toHaveLength(1)
    expect(launch.mock.calls.map(([step]) => step.round)).toEqual(
      conditionFault ? [1, 1, 1, 1] : [1, 1, 1],
    )
  },
)

describe('refinement', () => {
  const dir = '/runs/refinement-12'
  const source = (options: string) => ({
    file: 'refinement.yaml',
    text: `version: 1
name: refinement
steps:
  refine: { kind: refine-story${options} }
  tasks: { kind: plan-tasks }
`,
  })

  describe('refinement kinds (#678 AC-1 and AC-9)', () => {
    it.each([
      ['', 'parked'],
      [', with: { mode: autonomous }', 'done'],
      [', with: { mode: autonomous }', 'parked', 'Which users should see this?'],
    ] as const)('runs %s as %s', async (options, outcome, question?: string) => {
      const files = createMemoryFiles()
      const messages: string[] = []
      await start({ dir, files }, source(options), { card: '12' })
      const result = await runSteps(
        {
          files,
          style: 'instruction',
          isSafeText: () => true,
          async launch(step, message) {
            messages.push(message)
            const output =
              step.kind === 'refine-story'
                ? question === undefined
                  ? {
                      status: 'ok',
                      summary: 'Refined',
                      boardStatus: 'Draft',
                      riskTag: 'risk:green',
                      openQuestions: [],
                    }
                  : { status: 'needs-decision', summary: question }
                : { status: 'ok', summary: 'Planned', boardStatus: 'Draft', tasks: 2 }
            return { final: '```json\n' + JSON.stringify(output) + '\n```' }
          },
        },
        dir,
      )
      expect(result.run).toBe(outcome)
      expect(messages).toHaveLength(options === '' ? 0 : question === undefined ? 2 : 1)
      if (options !== '') expect(messages[0]).toContain('- mode: autonomous')
      if (outcome === 'done') expect(messages[1]).toContain('boardStatus')
      if (question !== undefined) expect(result.last?.summary).toBe(question)
    })

    // #713 AC-3/6: disabling classification must work on an unlabeled card.
    it.each([
      [', with: { mode: autonomous, classify: false }', undefined, [], 'done'],
      [', with: { mode: autonomous, classify: false }', 'risk:green', [], 'done'],
      [', with: { mode: autonomous }', 'risk:green', ['risk:green'], 'done'],
      [', with: { mode: autonomous }', 'risk:green', [], 'failed'],
      [', with: { mode: autonomous }', undefined, [], 'failed'],
    ] as const)(
      'confirms classification option %s with risk %s',
      async (options, riskTag, labels, outcome) => {
        const files = createMemoryFiles()
        await start({ dir, files }, source(options), { card: '12' })
        let boardStatus = 'Draft'
        const result = await runSteps(
          {
            files,
            style: 'instruction',
            isSafeText: () => true,
            async launch(step) {
              const outputs =
                step.kind === 'refine-story'
                  ? { openQuestions: [], ...(riskTag === undefined ? {} : { riskTag }) }
                  : { tasks: 1 }
              return {
                final:
                  '```json\n' +
                  JSON.stringify({ status: 'ok', summary: 'Prepared', boardStatus, ...outputs }) +
                  '\n```',
              }
            },
            async readResultFacts() {
              return {
                card: {
                  boardStatus,
                  labels,
                  body: '## Acceptance Criteria\n\n## Technical Analysis\n\n## Assumptions\n\n## Task Breakdown\n\n- [ ] **T-1**: Verify',
                },
              }
            },
            async confirmState(target) {
              boardStatus = target
            },
          },
          dir,
        )
        expect(result.run).toBe(outcome)
        if (outcome === 'done') expect(boardStatus).toBe('Ready')
      },
    )

    it('sets Ready on successful refinement by default and respects overrides', () => {
      expect(cardStateOf({ kind: 'refine-story' })).toEqual({ state: 'Ready', when: 'end' })
      expect(cardStateOf({ kind: 'refine-story', state: 'Review' })).toEqual({
        state: 'Review',
        when: 'end',
      })
      expect(cardStateOf({ kind: 'refine-story', state: 'none' })).toBeUndefined()
    })

    it.each([true, false])(
      'R744-17: resumes task planning with risk label present: %s',
      async present => {
        const files = createMemoryFiles()
        const run = { dir, files }
        const workflow = source(', state: none, with: { mode: autonomous }')
        const steps: string[] = []
        const riskTag = 'risk:green'
        let labels = [riskTag]
        let boardStatus = 'Draft'
        let timedOut = true
        const host: WorkflowHost = {
          files,
          style: 'instruction',
          isSafeText: () => true,
          async launch(step) {
            steps.push(step.id)
            if (step.kind === 'plan-tasks' && timedOut)
              return {
                fault: {
                  kind: 'timeout',
                  detail: 'timeout',
                  exitCode: null,
                  signal: 'SIGTERM',
                  elapsedMs: 60000,
                  stderrTail: [],
                },
              }
            const outputs =
              step.kind === 'refine-story' ? { riskTag, openQuestions: [] } : { tasks: 1 }
            return {
              final:
                '```json\n' +
                JSON.stringify({ status: 'ok', summary: 'Prepared', boardStatus, ...outputs }) +
                '\n```',
            }
          },
          async readResultFacts() {
            return {
              card: {
                boardStatus,
                labels,
                body: '## Acceptance Criteria\n\n## Technical Analysis\n\n## Assumptions\n\n## Task Breakdown\n\n- [ ] **T-1**: Add a test',
              },
            }
          },
          async confirmState(target) {
            boardStatus = target
          },
        }
        await start(run, workflow, { card: '12' })
        expect((await runSteps(host, dir)).last?.reason).toBe('no-result')
        expect(boardStatus).toBe('Draft')

        timedOut = false
        if (!present) labels = []
        await start(run, workflow, { card: '12' })
        const result = await runSteps(host, dir)
        expect(steps).toEqual(['refine', 'tasks', 'tasks'])
        expect(result.run).toBe(present ? 'done' : 'failed')
        expect(boardStatus).toBe(present ? 'Ready' : 'Draft')
        if (!present) {
          expect(result.last?.reason).toBe('result-not-confirmed')
          expect(result.last?.detail).toContain('riskTag')
        }
      },
    )
  })
})
