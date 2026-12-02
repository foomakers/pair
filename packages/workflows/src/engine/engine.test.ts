import {
  findingCountsOf,
  frozenConfiguration,
  hashOf,
  next,
  record,
  recordFault,
  start,
  type RunDirectory,
} from '.'
import { buildMessage, checkAgentResult } from '../dispatch'
import { kindByName, settle } from '../kinds'
import { createMemoryFiles } from './memory-files'
import { validate } from '../validate'
import { runGate, type FactReader } from '../checks'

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
const stateOf = (run: RunDirectory) =>
  JSON.parse(run.files.readFileSync(`${DIR}/state.json`)) as {
    steps: Record<string, { state: string }>
  }
const statesOf = (run: RunDirectory) =>
  Object.fromEntries(Object.entries(stateOf(run).steps).map(([id, step]) => [id, step.state]))

describe('#700 AC-3 review finding origin', () => {
  const finding = { id: 'a', severity: 'Minor', title: 'note', blocking: false }

  it.each(['new', 'carried'])('accepts origin %s', origin => {
    expect(
      settle(kindByName.review, { ...REVIEWED, findings: [{ ...finding, origin }] }).status,
    ).toBe('ok')
  })

  it.each([undefined, 'resolved'])('rejects invalid origin %s', origin => {
    expect(
      settle(kindByName.review, { ...REVIEWED, findings: [{ ...finding, origin }] }),
    ).toMatchObject({
      status: 'failed',
      reason: 'invalid-result',
    })
  })
})

describe('engine: a linear run (AC-1)', () => {
  it('starts with a frozen copy and every step pending', async () => {
    const run = open()
    expect(await start(run, SOURCE, { card: '627' })).toEqual({ status: 'started', warnings: [] })
    expect(run.files.readFileSync(`${DIR}/workflow.yaml`)).toBe(QUICK)
    expect(stateOf(run)).toEqual({
      schemaVersion: 1,
      workflow: { name: 'quick', hash: hashOf(QUICK) },
      card: '627',
      steps: { implement: { state: 'pending' }, review: { state: 'pending' } },
    })
  })

  it('hands out the steps in file order, each with the outputs of the ones before, until done', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })

    expect(await next(run)).toEqual({
      run: 'running',
      ready: [
        {
          id: 'implement',
          kind: 'implement',
          uses: 'pair-process-implement',
          interactive: false,
          with: { gates: ['quality-gate'] },
          startState: 'In Progress',
          assignment: { value: 'me', source: 'default' },
          inputs: { card: '627' },
          attempt: 1,
        },
      ],
    })
    expect(statesOf(run)).toEqual({ implement: 'running', review: 'pending' })
    await record(run, 'implement', IMPLEMENTED, 'final message')

    expect(await next(run)).toEqual({
      run: 'running',
      ready: [
        {
          id: 'review',
          kind: 'review',
          uses: 'pair-process-review',
          interactive: false,
          with: {},
          inputs: { card: '627', pr: 12, head: HEAD },
          attempt: 1,
        },
      ],
    })
    await record(run, 'review', REVIEWED)

    expect(await next(run)).toEqual({ run: 'done', ready: [] })
    expect(statesOf(run)).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('keeps the validated result, the outputs and the final message of a step', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED, 'final message')
    expect(JSON.parse(run.files.readFileSync(`${DIR}/steps/implement/result.json`))).toEqual(
      IMPLEMENTED,
    )
    expect(run.files.readFileSync(`${DIR}/steps/implement/output.log`)).toBe('final message')
    expect(run.files.existsSync(`${DIR}/steps/implement/handoff.md`)).toBe(false)
    expect(stateOf(run).steps['implement']).toEqual({
      state: 'ok',
      executions: 1,
      summary: 'PR opened',
      outputs: { branch: 'feature/US-627-x', pr: 12, head: HEAD },
    })
  })

  it('resumes an interrupted run and keeps each host and actual model (#696 AC-4/AC-5)', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    await next(run)
    const pairRun = { host: 'pair-run', model: 'claude-sonnet-5-5', output: 'CLI result' } as const
    await record(run, 'implement', IMPLEMENTED, pairRun)
    expect((await next(run)).ready[0]).toMatchObject({ id: 'review', attempt: 1 })

    const resumed = { dir: run.dir, files: run.files }
    expect(await start(resumed, SOURCE, { card: '627' })).toMatchObject({ status: 'resumed' })
    expect((await next(resumed)).ready[0]).toMatchObject({ id: 'review', attempt: 2 })
    const session = { host: 'session', model: 'claude-opus-5-5', output: 'Session result' } as const
    await record(resumed, 'review', REVIEWED, session)

    expect((await next(resumed)).run).toBe('done')
    expect(stateOf(resumed).steps).toMatchObject({
      implement: { state: 'ok', executions: 1, host: 'pair-run', model: 'claude-sonnet-5-5' },
      review: { state: 'ok', executions: 2, host: 'session', model: 'claude-opus-5-5' },
    })
  })

  it('names the hash of the frozen workflow by its algorithm', () => {
    expect(hashOf('')).toBe(
      'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
  })

  it('archives nothing on a first start', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    expect(run.files.existsSync(`${DIR}/archive`)).toBe(false)
  })

  it('gives a generic step every scalar produced so far, and no list', async () => {
    const run = open()
    const text = `${QUICK}  notes:\n    kind: generic\n    skill: my-skill\n`
    await start(run, { text, file: 'workflows/quick.yaml' }, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'review', REVIEWED)
    expect((await next(run)).ready).toEqual([
      {
        id: 'notes',
        kind: 'generic',
        uses: 'my-skill',
        interactive: false,
        with: {},
        inputs: {
          card: '627',
          branch: 'feature/US-627-x',
          pr: 12,
          head: HEAD,
          verdict: 'approved',
          reportPath: '.pair/working/reviews/report.md',
          reviewedHead: HEAD,
        },
        attempt: 1,
      },
    ])
  })

  it('keeps no output.log for a step recorded without a final message', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    expect(run.files.existsSync(`${DIR}/steps/implement/output.log`)).toBe(false)
  })

  it('writes state.json through a temp file, never in place', async () => {
    const run = open()
    const written: string[] = []
    const writeFile = run.files.writeFile
    run.files.writeFile = async (path, content) => {
      written.push(path)
      await writeFile(path, content)
    }
    await start(run, SOURCE, { card: '627' })
    expect(written).toContain(`${DIR}/state.json.tmp`)
    expect(written).not.toContain(`${DIR}/state.json`)
    expect(run.files.existsSync(`${DIR}/state.json.tmp`)).toBe(false)
  })
})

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
      `kind: implement\n    prompt: ${prompt}\n    prompt-at: before`,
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

describe('engine: handoff storage (#698 AC-3)', () => {
  const handoff = `# Notes\n\n${'word '.repeat(797)}last`
  const path = `${DIR}/steps/implement/handoff.md`

  it.each([800, 801])('records an ok step with a %i-word handoff', async words => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    await next(run)
    const result = await record(run, 'implement', {
      ...IMPLEMENTED,
      handoff: words === 800 ? handoff : `${handoff} overflow`,
    })

    expect(result.status).toBe('ok')
    const stored = run.files.readFileSync(path)
    expect(stored).toContain(handoff)
    if (words === 800) expect(stored.trimEnd()).toBe(handoff)
    else {
      expect(stored).not.toContain('overflow')
      expect(stored.slice(handoff.length)).toMatch(/\btruncated\b/i)
    }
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

describe('loop rounds (#670 AC-1–AC-6)', () => {
  const text = `version: 1
name: quick
steps:
  implement:
    kind: implement
  rounds:
    kind: loop
    until: review
    max: 2
    on-max: escalate
    steps:
      review: { kind: review }
      fix: { kind: fix }
`
  const source = { text, file: 'workflows/quick.yaml' }
  const findings = [{ id: 'a', severity: 'Major', title: 'gap', blocking: true, origin: 'new' }]
  const failedReview = {
    status: 'failed',
    summary: 'gap',
    verdict: 'changes-requested',
    reportPath: '.pair/working/reviews/report.md',
    reviewedHead: HEAD,
    findings,
  }
  const fixed = {
    status: 'ok',
    summary: 'fixed',
    head: HEAD,
    resolutions: [{ id: 'a', status: 'resolved', reason: 'fixed' }],
  }

  async function opened(definition = source) {
    const run = open()
    await start(run, definition, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    return run
  }

  it('hands the host an interactive loop child (#696 AC-2)', async () => {
    const run = open()
    const interactive = text.replace(
      'review: { kind: review }',
      'review: { kind: review, interactive: true }',
    )
    await start(run, { ...source, text: interactive }, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)

    expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/review', interactive: true })
  })

  describe('#728 AC-3: legacy parked run migration', () => {
    const statePath = `${DIR}/state.json`
    const telemetryPath = `${DIR}/telemetry.jsonl`
    const parked = { executions: 2, reason: 'needs-human', outputs: { findings } }
    const originalState = {
      schemaVersion: 1,
      workflow: { name: 'quick', hash: hashOf(text) },
      card: '627',
      steps: {
        implement: { state: 'ok', executions: 2, outputs: { pr: 12, head: HEAD } },
        rounds: { state: 'needs-human', ...parked },
        'rounds/review': { state: 'failed', round: 2, executions: 2, outputs: { findings } },
        'rounds/fix': { state: 'ok', round: 2, executions: 2 },
      },
      loops: {
        rounds: { round: 2, max: 2, exhausted: true, untilResult: { findings } },
      },
      latest: { status: 'needs-human', head: HEAD },
    }
    const identity = { schema: 2, run: 'quick-627', workflow: 'quick', card: '627' }
    const tokens = {
      read: { value: 12, source: 'measured' },
      cached: { value: 4, source: 'measured' },
      written: { value: 3, source: 'measured' },
    }
    const implementation = {
      ...identity,
      type: 'step',
      step: 'implement',
      kind: 'implement',
      uses: 'pair-process-implement',
      host: 'pair-run',
      engine: 'codex',
      startedAt: '2026-11-21T10:00:00.000Z',
      durationMs: 400,
      tokens,
      attempt: 1,
    }
    const priorAttempt = { ...implementation, status: 'needs-human', reason: 'needs-human' }
    const successfulAttempt = { ...implementation, status: 'ok', attempt: 2 }
    const closing = {
      ...identity,
      type: 'run',
      status: 'parked',
      durationMs: 800,
      steps: 2,
      tokens,
    }
    const originalTelemetry = [priorAttempt, successfulAttempt, closing]
    const migratedState = {
      ...originalState,
      steps: { ...originalState.steps, rounds: { state: 'needs-decision', ...parked } },
    }
    const migratedTelemetry = [
      { ...priorAttempt, status: 'needs-decision' },
      successfulAttempt,
      closing,
    ]
    const telemetryText = (records: typeof originalTelemetry) =>
      records.map(record => `${JSON.stringify(record)}\n`).join('')

    function saved(state = originalState, telemetry = originalTelemetry) {
      return {
        dir: DIR,
        files: createMemoryFiles({
          [`${DIR}/workflow.yaml`]: text,
          [statePath]: `${JSON.stringify(state, null, 2)}\n`,
          [telemetryPath]: telemetryText(telemetry),
        }),
      }
    }

    const persistedFiles = (run: RunDirectory) => [
      stateOf(run),
      run.files
        .readFileSync(telemetryPath)
        .trimEnd()
        .split('\n')
        .map(line => JSON.parse(line) as unknown),
    ]

    it('renames saved statuses and preserves both files and the parked loop', async () => {
      const run = saved()
      expect(await start(run, source, { card: '627' })).toEqual({ status: 'parked', warnings: [] })
      expect(persistedFiles(run)).toEqual([migratedState, migratedTelemetry])
    })

    it('leaves already migrated files untouched on resume', async () => {
      const run = saved(migratedState, migratedTelemetry)
      const write = vi.spyOn(run.files, 'writeFile')

      expect(await start(run, source, { card: '627' })).toEqual({ status: 'parked', warnings: [] })
      expect(write).not.toHaveBeenCalled()
    })

    it('#728 AC-3 F3: preserves telemetry when replacement is interrupted and retries', async () => {
      const run = saved()
      const rename = run.files.rename
      const interrupt = vi.spyOn(run.files, 'rename').mockImplementation(async (from, to) => {
        if (to === telemetryPath) throw new Error('interrupted migration')
        await rename(from, to)
      })

      const started = await start(run, source, { card: '627' })
      expect(started.status).toBe('parked')
      expect(persistedFiles(run)).toEqual([migratedState, originalTelemetry])
      interrupt.mockRestore()

      expect(await start(run, source, { card: '627' })).toEqual({ status: 'parked', warnings: [] })
      expect(persistedFiles(run)).toEqual([migratedState, migratedTelemetry])
    })
  })

  it('exits on the until result before later steps', async () => {
    const run = await opened()
    expect((await next(run)).ready[0]).toMatchObject({
      id: 'rounds/review',
      round: 1,
      inputs: { pr: 12, head: HEAD },
    })
    await record(run, 'rounds/review', REVIEWED)
    expect(await next(run)).toEqual({ ready: [], run: 'done' })
    expect(run.files.existsSync(`${DIR}/steps/rounds/review/round-1/result.json`)).toBe(true)
  })

  it('passes failed review outputs to fix, then begins the next round with its latest head', async () => {
    const run = await opened()
    await next(run)
    await record(run, 'rounds/review', failedReview)
    expect((await next(run)).ready[0]).toMatchObject({
      id: 'rounds/fix',
      interactive: false,
      round: 1,
      inputs: { findings },
    })
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).ready[0]).toMatchObject({
      id: 'rounds/review',
      round: 2,
      inputs: { head: HEAD },
    })
  })

  it('#700 AC-3 passes the previous review findings into the next round', async () => {
    const run = await opened()
    const previous = [
      { id: 'a', severity: 'Major', title: 'gap', blocking: true, origin: 'new' },
      { id: 'b', severity: 'Minor', title: 'note', blocking: false, origin: 'new' },
    ]
    await next(run)
    await record(run, 'rounds/review', { ...failedReview, findings: previous })
    await next(run)
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).ready[0]).toMatchObject({
      id: 'rounds/review',
      round: 2,
      inputs: { findings: previous },
    })
  })

  it('#700 AC-3 retains each round’s finding counts across subsequent rounds and resume', async () => {
    const run = await opened()
    const finding = (id: string, origin: string) => ({
      id,
      severity: 'Major',
      title: id,
      blocking: true,
      origin,
    })
    await next(run)
    await record(run, 'rounds/review', {
      ...failedReview,
      findings: [finding('a', 'new'), finding('b', 'new')],
    })
    await next(run)
    await record(run, 'rounds/fix', fixed)
    await next(run)
    await record(run, 'rounds/review', {
      ...failedReview,
      findings: [finding('b', 'new'), finding('c', 'new')],
    })
    const counts = [
      { open: 2, blockingOpen: 2, resolved: 0, new: 2 },
      { open: 2, blockingOpen: 2, resolved: 1, new: 1 },
    ]
    expect.soft(findingCountsOf(run, 'rounds/review', 1)).toEqual(counts[0])
    expect.soft(findingCountsOf(run, 'rounds/review', 2)).toEqual(counts[1])
    await next(run)
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).run).toBe('parked')
    expect(
      await start(run, source, { card: '627', moreRounds: 1, requestedBy: 'rucka' }),
    ).toMatchObject({ status: 'resumed' })
    expect.soft(findingCountsOf(run, 'rounds/review', 1)).toEqual(counts[0])
    expect(findingCountsOf(run, 'rounds/review', 2)).toEqual(counts[1])
  })

  describe('loop handoff (#698 AC-8)', () => {
    const reviewHandoff = '## Review notes\n\n- Add a regression test.'
    const fixHandoff = '## Fix notes\n\n- The new test covers the gap.'
    const withHandoff = {
      ...source,
      text: text
        .replace('review: { kind: review }', 'review: { kind: review, context: handoff }')
        .replace('fix: { kind: fix }', 'fix: { kind: fix, context: handoff }'),
    }

    it('passes the preceding step handoff into the first loop child', async () => {
      const run = open()
      const handoff = '## Implementation notes\n\n- The PR is ready.'
      await start(run, withHandoff, { card: '627' })
      await next(run)
      await record(run, 'implement', { ...IMPLEMENTED, handoff })

      const [review] = (await next(run)).ready
      expect(review).toMatchObject({ id: 'rounds/review', round: 1, handoff })
    })

    it('passes the failed review handoff to fix in the same round', async () => {
      const run = await opened(withHandoff)
      await next(run)
      await record(run, 'rounds/review', { ...failedReview, handoff: reviewHandoff })

      const [fix] = (await next(run)).ready
      expect(fix).toMatchObject({
        id: 'rounds/fix',
        round: 1,
        inputs: { findings },
        handoff: reviewHandoff,
      })
    })

    it.each([
      ['handoff', withHandoff, { ...fixed, handoff: fixHandoff }, fixHandoff],
      ['missing handoff', withHandoff, fixed, undefined],
      ['fresh review', source, { ...fixed, handoff: fixHandoff }, undefined],
    ])(
      'uses the immediate predecessor across rounds with %s',
      async (_, definition, result, expected) => {
        const run = await opened(definition)
        await next(run)
        await record(run, 'rounds/review', { ...failedReview, handoff: reviewHandoff })
        await next(run)
        await record(run, 'rounds/fix', result)

        const [review] = (await next(run)).ready
        expect(review).toMatchObject({ id: 'rounds/review', round: 2, inputs: { head: HEAD } })
        if (expected === undefined) expect(review).not.toHaveProperty('handoff')
        else expect(review).toHaveProperty('handoff', expected)
      },
    )
  })

  it('counts another failed step as a spent round and parks at max', async () => {
    const run = await opened()
    await next(run)
    await record(run, 'rounds/review', failedReview)
    await next(run)
    await record(run, 'rounds/fix', { ...fixed, status: 'failed', reason: 'gate' })
    expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/review', round: 2 })
    await record(run, 'rounds/review', failedReview)
    await next(run)
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).run).toBe('parked')
    expect(stateOf(run).steps.rounds).toMatchObject({
      state: 'exhausted',
      outputs: { findings: findings.map(one => ({ ...one, origin: 'carried' })) },
    })
    expect(await start(run, source, { card: '627' })).toEqual({ status: 'parked', warnings: [] })
    expect(await start(run, source, { card: '627', moreRounds: 1, requestedBy: 'rucka' })).toEqual({
      status: 'resumed',
      warnings: [],
    })
    expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/review', round: 3 })
  })

  it('passes the latest loop head to a following review (#670-loop-outputs)', async () => {
    const run = open()
    await start(run, { ...source, text: text + '  final: { kind: review }\n' }, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'rounds/review', failedReview)
    await next(run)
    const newer = 'b'.repeat(40)
    await record(run, 'rounds/fix', { ...fixed, head: newer })
    await next(run)
    await record(run, 'rounds/review', { ...REVIEWED, reviewedHead: newer })
    expect((await next(run)).ready[0]?.inputs.head).toBe(newer)
  })

  it.each([false, true])(
    'keeps parked reconfiguration consistent with grant %s (#670-reconfigure-budget)',
    async grant => {
      const run = await opened()
      for (let round = 0; round < 2; round++) {
        await next(run)
        await record(run, 'rounds/review', failedReview)
        await next(run)
        await record(run, 'rounds/fix', fixed)
      }
      const configuration = {
        text: 'version: 1\nname: c\ndefaults: { engine: codex }\nsteps: { rounds: { max: 4 } }\n',
      }
      await start(run, source, {
        card: '627',
        reconfigure: true,
        configuration,
        ...(grant ? { moreRounds: 1 } : {}),
      })
      expect(stateOf(run).loops.rounds.max).toBe(grant ? 3 : 4)
      expect(stateOf(run).configuration).toBeDefined()
      expect(run.files.readFileSync(`${DIR}/configuration.yaml`, 'utf8')).toBe(configuration.text)
    },
  )

  it('preserves granted rounds across batch reconfiguration (#761)', async () => {
    const run = await opened()
    for (let round = 0; round < 2; round++) {
      await next(run)
      await record(run, 'rounds/review', failedReview)
      await next(run)
      await record(run, 'rounds/fix', fixed)
    }
    await start(run, source, { card: '627', moreRounds: 5 })
    const configuration = {
      text: 'version: 1\nname: c\ndefaults: { engine: codex }\nsteps: { rounds: { max: 2 } }\n',
    }
    await start(run, source, { card: '627', configuration, reconfigure: true })
    expect(stateOf(run).loops.rounds.max).toBe(7)
    expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/review', round: 3 })
    await record(run, 'rounds/review', failedReview)
    expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/fix', round: 3 })
  })

  it('increments attempts across rounds and grants (#670-telemetry-attempt)', async () => {
    const run = await opened()
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (attempt === 3) await start(run, source, { card: '627', moreRounds: 1 })
      expect((await next(run)).ready[0]?.attempt).toBe(attempt)
      await record(run, 'rounds/review', failedReview)
      expect((await next(run)).ready[0]?.attempt).toBe(attempt)
      await record(run, 'rounds/fix', fixed)
    }
  })

  it('resumes needs-decision at the same step and round', async () => {
    const run = await opened()
    await next(run)
    await record(run, 'rounds/review', { status: 'needs-decision', summary: 'decision' })
    expect((await next(run)).run).toBe('parked')
    await start(run, source, { card: '627' })
    expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/review', round: 1 })
  })

  it('fails after max when on-max is fail', async () => {
    const run = open()
    const failSource = {
      text: text.replace('max: 2', 'max: 1').replace('on-max: escalate', 'on-max: fail'),
      file: source.file,
    }
    await start(run, failSource, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'rounds/review', failedReview)
    await next(run)
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).run).toBe('failed')
    expect(statesOf(run).rounds).toBe('exhausted')
    expect(await start(run, failSource, { card: '627' })).toEqual({
      status: 'failed',
      warnings: [],
    })
  })

  it('exits when until is the last step', async () => {
    const run = open()
    const lastSource = { text: text.replace('until: review', 'until: fix'), file: source.file }
    await start(run, lastSource, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'rounds/review', failedReview)
    await next(run)
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).run).toBe('done')
  })

  it.each([
    ['exhaustion', failedReview, 'exhausted'],
    ['convergence', REVIEWED, 'ok'],
  ] as const)(
    'routes to the fallback only after %s (#728 AC-13, AC-14)',
    async (_, result, state) => {
      const definition = {
        ...source,
        text:
          text
            .replace('max: 2', 'max: 1')
            .replace('on-max: escalate', 'escalate: { exhausted: continue }') +
          '  fallback: { kind: implement, when: { output: rounds.status, is: [exhausted] } }\n',
      }
      const run = await opened(definition)
      expect((await next(run)).ready[0]?.id).toBe('rounds/review')
      await record(run, 'rounds/review', result)
      if (state === 'exhausted') {
        expect((await next(run)).ready[0]?.id).toBe('rounds/fix')
        await record(run, 'rounds/fix', fixed)
        expect((await next(run)).ready[0]?.id).toBe('fallback')
      } else {
        expect(await next(run)).toMatchObject({
          run: 'done',
          ready: [],
          skipped: [{ id: 'fallback' }],
        })
      }
      expect(statesOf(run).rounds).toBe(state)
    },
  )

  it('parks at an explicit exhaustion stop and reopens only that loop with a grant (#728 AC-7, AC-13)', async () => {
    const definition = {
      ...source,
      text:
        text
          .replace('max: 2', 'max: 1')
          .replace('on-max: escalate', 'escalate: { exhausted: { do: stop, comment: Stuck } }') +
        '  final: { kind: review }\n',
    }
    const run = await opened(definition)
    await next(run)
    await record(run, 'rounds/review', failedReview)
    await next(run)
    await record(run, 'rounds/fix', fixed)
    expect(await next(run)).toEqual({ run: 'parked', ready: [] })
    expect(statesOf(run)).toMatchObject({ implement: 'ok', rounds: 'exhausted', final: 'pending' })
    expect((await start(run, definition, { card: '627' })).status).toBe('parked')
    expect((await start(run, definition, { card: '627', moreRounds: 1 })).status).toBe('resumed')
    expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/review', round: 2 })
  })

  it.each([
    ['stop', 'failed', []],
    ['continue', 'running', ['rounds/review']],
  ] as const)(
    'applies a child failed rule of %s before the until step (#728 AC-5, AC-7)',
    async (action, status, ready) => {
      const definition = {
        ...source,
        text: text.replace(
          '      review: { kind: review }\n      fix: { kind: fix }',
          `      build: { kind: implement, escalate: { failed: ${action} } }\n      review: { kind: review }`,
        ),
      }
      const run = await opened(definition)
      expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/build', round: 1 })
      await record(run, 'rounds/build', { status: 'failed', summary: 'build failed' })
      const after = await next(run)
      expect(after.run).toBe(status)
      expect(after.ready.map(step => step.id)).toEqual(ready)
      if (action === 'stop') {
        expect((await start(run, definition, { card: '627' })).status).toBe('resumed')
        expect((await next(run)).ready[0]).toMatchObject({
          id: 'rounds/build',
          round: 1,
          attempt: 2,
        })
      }
    },
  )

  it('uses only the frozen configuration max for a loop', async () => {
    const run = open()
    await start(run, source, {
      card: '627',
      configuration: {
        text: 'version: 1\nname: c\ndefaults: { engine: codex }\nsteps: { rounds: { max: 4 } }\n',
      },
    })
    expect(JSON.parse(run.files.readFileSync(`${DIR}/state.json`)).loops.rounds.max).toBe(4)
  })
})

describe('engine: outcomes and resume (AC-6)', () => {
  async function runUntilReview(result: unknown, source = SOURCE) {
    const run = open()
    await start(run, source, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'review', result)
    return run
  }

  it.each([
    ['failed', { status: 'failed', summary: 'one blocking finding', reason: 'blocking' }, 'failed'],
    ['needs-decision', { status: 'needs-decision', summary: 'a decision is needed' }, 'parked'],
  ] as const)('stops on a %s step and resumes from it', async (state, result, halted) => {
    const run = await runUntilReview(result)
    expect(await next(run)).toEqual({ run: halted, ready: [] })
    expect(statesOf(run)).toEqual({ implement: 'ok', review: state })

    expect(await start(run, SOURCE, { card: '627' })).toEqual({ status: 'resumed', warnings: [] })
    expect(stateOf(run).steps).toMatchObject({
      implement: { state: 'ok' },
      review: { state: 'pending' },
    })
    const resumed = await next(run)
    expect(resumed.ready.map(step => step.id)).toEqual(['review'])
    expect(resumed.ready[0]?.inputs).toEqual({ card: '627', pr: 12, head: HEAD })
  })

  it.each([
    ['failed', 'failed'],
    ['blocked', 'parked'],
    ['needs-decision', 'parked'],
  ] as const)(
    'stops on explicit %s and resumes only that step (#728 AC-6, AC-7)',
    async (status, halted) => {
      const source = {
        ...SOURCE,
        text: `${QUICK}    escalate: { ${status}: stop }\n  later: { kind: implement }\n`,
      }
      const run = await runUntilReview({ status, summary: 'check failed', reason: 'check' }, source)
      expect(await next(run)).toEqual({ run: halted, ready: [] })
      expect(statesOf(run)).toEqual({ implement: 'ok', review: status, later: 'pending' })

      expect((await start(run, source, { card: '627' })).status).toBe('resumed')
      expect((await next(run)).ready[0]).toMatchObject({ id: 'review', attempt: 2 })
    },
  )

  it('keeps a continued failure settled when resuming a later blocked step (#728 AC-5, AC-7)', async () => {
    const source = {
      ...SOURCE,
      text: `version: 1
name: quick
steps:
  implement: { kind: implement, on-failed: continue }
  fallback:
    kind: implement
    when: { output: implement.status, is: [failed] }
    escalate: { blocked: stop }
`,
    }
    const run = open()
    await start(run, source, { card: '627' })
    await next(run)
    await record(run, 'implement', { status: 'failed', summary: 'first model failed' })
    expect((await next(run)).ready[0]?.id).toBe('fallback')
    await record(run, 'fallback', { status: 'blocked', summary: 'no token' })
    expect((await next(run)).run).toBe('parked')

    expect((await start(run, source, { card: '627' })).status).toBe('resumed')
    expect(statesOf(run).implement).toBe('failed')
    expect((await next(run)).ready[0]).toMatchObject({ id: 'fallback', attempt: 2 })
  })

  it('#728 AC-3 F2: keeps a legacy step parked until explicit resume', async () => {
    const run = await runUntilReview({ status: 'needs-decision', summary: 'a decision is needed' })
    const path = `${DIR}/state.json`
    const saved = stateOf(run)
    saved.steps['review'] = { ...saved.steps['review'], state: 'needs-human' }
    run.files.entries.set(path, JSON.stringify(saved))

    expect(await next(run)).toEqual({ run: 'parked', ready: [] })
    expect(stateOf(run).steps['review']).toEqual({
      ...saved.steps['review'],
      state: 'needs-decision',
    })
    expect((await start(run, SOURCE, { card: '627' })).status).toBe('resumed')
    expect((await next(run)).ready[0]).toMatchObject({ id: 'review', attempt: 2 })
  })

  it('records a result that breaks the kind contract as failed, invalid-result', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    await next(run)
    const settled = await record(run, 'implement', { ...IMPLEMENTED, pr: '12' })
    expect(settled).toEqual({
      status: 'failed',
      reason: 'invalid-result',
      summary: 'the result does not match the implement contract',
      detail: 'pr: expected integer, found string "12"',
    })
    expect(await next(run)).toEqual({ run: 'failed', ready: [] })
    expect(stateOf(run).steps['implement']).toEqual({
      state: 'failed',
      executions: 1,
      summary: 'the result does not match the implement contract',
      reason: 'invalid-result',
      detail: 'pr: expected integer, found string "12"',
      outputs: {},
    })
  })

  it('starts over a run that recorded no step yet', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    const now = new Date('2026-11-20T10:00:00.000Z')
    expect((await start(run, SOURCE, { card: '627', restart: true, now })).status).toBe('started')
    expect(run.files.existsSync(`${DIR}/archive/2026-11-20T10-00-00-000Z/state.json`)).toBe(true)
  })

  it('hands out again a step left running by an interrupted launch', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    await next(run)
    // the process dies here: nothing is recorded
    expect(await start(run, SOURCE, { card: '627' })).toEqual({ status: 'resumed', warnings: [] })
    // the second launch of the step is its second execution (PR #714 Q4)
    expect((await next(run)).ready.map(step => [step.id, step.attempt])).toEqual([['implement', 2]])
  })

  it('does nothing on a complete run', async () => {
    const run = await runUntilReview(REVIEWED)
    expect(await start(run, SOURCE, { card: '627' })).toEqual({ status: 'complete', warnings: [] })
    expect(await next(run)).toEqual({ run: 'done', ready: [] })
  })

  it('archives the run and starts over on restart', async () => {
    const run = await runUntilReview(REVIEWED)
    const now = new Date('2026-11-20T10:00:00.000Z')
    expect(await start(run, SOURCE, { card: '627', restart: true, now })).toEqual({
      status: 'started',
      warnings: [],
    })
    expect(statesOf(run)).toEqual({ implement: 'pending', review: 'pending' })
    const archived = `${DIR}/archive/2026-11-20T10-00-00-000Z`
    expect(run.files.existsSync(`${archived}/state.json`)).toBe(true)
    expect(run.files.existsSync(`${archived}/workflow.yaml`)).toBe(true)
    expect(run.files.existsSync(`${archived}/steps/implement/result.json`)).toBe(true)
    expect(run.files.existsSync(`${DIR}/steps`)).toBe(false)
  })

  it.each([
    [
      'written by another version',
      (state: string) => JSON.stringify({ ...JSON.parse(state), schemaVersion: 2 }),
    ],
    ['that is not JSON', () => '{ "schemaVersion": 1, "steps"'],
  ])('archives a state file %s and starts over on restart (#712 r0-7)', async (_name, damage) => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    const broken = damage(run.files.readFileSync(`${DIR}/state.json`))
    await run.files.writeFile(`${DIR}/state.json`, broken)
    const now = new Date('2026-11-20T10:00:00.000Z')
    expect(await start(run, SOURCE, { card: '627', restart: true, now })).toEqual({
      status: 'started',
      warnings: [],
    })
    expect(statesOf(run)).toEqual({ implement: 'pending', review: 'pending' })
    expect(run.files.readFileSync(`${DIR}/archive/2026-11-20T10-00-00-000Z/state.json`)).toBe(
      broken,
    )
  })

  it('warns when the workflow file changed, and keeps the frozen copy', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    const changed = { ...SOURCE, text: QUICK.replace('  review:\n    kind: review\n', '') }
    expect(await start(run, changed, { card: '627' })).toEqual({
      status: 'resumed',
      warnings: [
        `workflows/quick.yaml changed after this run started: the frozen copy in ${DIR} is used`,
      ],
    })
    expect(run.files.readFileSync(`${DIR}/workflow.yaml`)).toBe(QUICK)
    expect(Object.keys(stateOf(run).steps)).toEqual(['implement', 'review'])
  })

  it.each([
    [
      'next before start',
      (run: RunDirectory) => next(run),
      `run-not-started: no state.json in ${DIR}`,
    ],
    [
      'record before start',
      (run: RunDirectory) => record(run, 'implement', IMPLEMENTED),
      `run-not-started: no state.json in ${DIR}`,
    ],
  ])('refuses %s', async (_name, act, message) => {
    await expect(act(open())).rejects.toThrow(message)
  })

  it('refuses a result for a step the workflow does not have', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    await expect(record(run, 'deploy', IMPLEMENTED)).rejects.toThrow(
      `step-unknown: deploy is not a step of ${DIR}`,
    )
  })

  it('refuses a state file written by another version', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    const state = { ...stateOf(run), schemaVersion: 2 }
    await run.files.writeFile(`${DIR}/state.json`, JSON.stringify(state))
    await expect(next(run)).rejects.toThrow(
      `run-state-unreadable: ${DIR}/state.json has schema version 2, this version reads 1 — start over with --restart`,
    )
  })

  it('refuses to start from a workflow that is not valid', async () => {
    const text = QUICK.replace('version: 1', 'version: 2')
    await expect(start(open(), { ...SOURCE, text }, { card: '627' })).rejects.toThrow(
      'workflow-invalid: unknown value 2',
    )
  })

  it('refuses to resume the run of another card', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    await expect(start(run, SOURCE, { card: '628' })).rejects.toThrow(
      `run-mismatch: ${DIR} is the run of card 627, not of card 628`,
    )
  })
})

describe('engine: on-failed (#708 AC-7)', () => {
  const FIX = { status: 'ok', summary: 'fixed', head: HEAD, resolutions: [] }
  const CHANGES = {
    status: 'failed',
    summary: 'blocking',
    reason: 'blocking-findings',
    verdict: 'changes-requested',
    reportPath: '.pair/working/reviews/report.md',
    reviewedHead: HEAD,
    findings: [{ id: 'F1', severity: 'Major', title: 't', blocking: true, origin: 'new' }],
  }
  const text = (policy: string) =>
    `${QUICK.replace('kind: review', `kind: review${policy}`)}  fix:\n    kind: fix\n`
  const opened = async (policy: string, changes = CHANGES) => {
    const run = open()
    await start(run, { text: text(policy), file: 'workflows/quick.yaml' }, { card: '627' })
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'review', changes)
    return run
  }

  it.each([
    ['stop', '', 'failed'],
    ['continue', '\n    on-failed: continue', 'running'],
  ])('a failed step with %s leaves the run %s', async (_name, policy, run) => {
    expect((await next(await opened(policy))).run).toBe(run)
  })

  it('retains and forwards a failed review handoff (#698 AC-2/AC-3)', async () => {
    const handoff = '## Follow-up\n\n- Add the missing assertion.'
    const changes = { ...CHANGES, handoff }
    const run = await opened('\n    on-failed: continue', changes)

    expect(statesOf(run).review).toBe('failed')
    expect(run.files.readFileSync(`${DIR}/steps/review/handoff.md`).trimEnd()).toBe(handoff)
    expect((await next(run)).ready[0]).toMatchObject({
      id: 'fix',
      handoff,
      inputs: { findings: CHANGES.findings, pr: 12 },
    })
  })

  it('hands the next step the outputs of the failed one, and the last step decides the run', async () => {
    const run = await opened('\n    on-failed: continue')
    const { ready } = await next(run)
    expect(ready[0]).toMatchObject({ id: 'fix', inputs: { findings: CHANGES.findings, pr: 12 } })
    await record(run, 'fix', FIX)
    expect((await next(run)).run).toBe('done')
  })

  it('a failed last step with continue still fails the run', async () => {
    const run = await opened('\n    on-failed: continue')
    await next(run)
    await record(run, 'fix', {
      status: 'failed',
      summary: 'x',
      reason: 'gate',
      head: HEAD,
      resolutions: [],
    })
    expect((await next(run)).run).toBe('failed')
  })

  it('needs-decision parks the run whatever on-failed says', async () => {
    const run = open()
    await start(
      run,
      { text: text('\n    on-failed: continue'), file: 'workflows/quick.yaml' },
      { card: '627' },
    )
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'review', { status: 'needs-decision', summary: 'x', reason: 'decide' })
    expect((await next(run)).run).toBe('parked')
  })
})

describe('engine: frozen configuration (#672 AC-7)', () => {
  const A = { text: 'name: a\n', override: { aliases: {} } }
  const B = { text: 'name: b\n' }
  const read = (run: RunDirectory) => stateOf(run) as { configuration?: unknown }

  it('freezes the copy and records the override in state.json', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627', configuration: A })
    expect(frozenConfiguration(run)).toBe(A.text)
    expect(read(run).configuration).toEqual({ hash: hashOf(A.text), override: A.override })
  })

  it('a resume keeps the copy and reports a changed source', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627', configuration: A })
    const resumed = await start(run, SOURCE, { card: '627', configuration: B })
    expect(frozenConfiguration(run)).toBe(A.text)
    expect(resumed.warnings.join()).toContain('configuration changed')
  })

  it('--reconfigure replaces the copy and leaves ok steps ok', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627', configuration: A })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    const resumed = await start(run, SOURCE, { card: '627', configuration: B, reconfigure: true })
    expect(resumed.warnings).toEqual([])
    expect(frozenConfiguration(run)).toBe(B.text)
    expect(read(run).configuration).toEqual({ hash: hashOf(B.text) })
    expect(statesOf(run)).toEqual({ implement: 'ok', review: 'pending' })
  })

  it('a run started without a configuration keeps none, and its resume says one now applies', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    const resumed = await start(run, SOURCE, { card: '627', configuration: A })
    expect(frozenConfiguration(run)).toBeUndefined()
    expect(resumed.warnings.join()).toContain('started with no configuration')
  })
})

it('keeps the replacement head through a review/fix replay (#726)', async () => {
  const source = {
    file: 'delivery.yaml',
    text: `version: 1
name: delivery
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 2
    on-max: escalate
    steps:
      review: { kind: review }
      fix: { kind: fix }
  gate: { kind: gate, with: { checks: [head-unchanged] } }
`,
  }
  const run = open()
  await start(run, source, { card: '627' })
  await next(run)
  await record(run, 'implement', IMPLEMENTED)
  await next(run)
  await record(run, 'rounds/review', REVIEWED)
  await next(run)
  await record(run, 'gate', { status: 'failed', summary: 'Head moved', reason: 'head-changed' })

  const replacement = 'b'.repeat(40)
  const repaired = 'c'.repeat(40)
  await start(run, source, {
    card: '627',
    replay: { from: 'rounds', inputs: { head: replacement } },
  })
  expect((await next(run)).ready[0]).toMatchObject({
    id: 'rounds/review',
    round: 1,
    inputs: { head: replacement },
  })
  await record(run, 'rounds/review', {
    ...REVIEWED,
    status: 'failed',
    verdict: 'changes-requested',
    reportPath: '.pair/working/reviews/report.md',
    reviewedHead: replacement,
    findings: [{ id: 'F1', severity: 'Major', title: 'Regression', blocking: true, origin: 'new' }],
  })
  await start(run, source, { card: '627' })
  expect((await next(run)).ready[0]).toMatchObject({
    id: 'rounds/fix',
    round: 1,
    inputs: { head: replacement, findings: [{ id: 'F1' }] },
  })
  await record(run, 'rounds/fix', {
    status: 'ok',
    summary: 'Fixed',
    head: repaired,
    resolutions: [],
  })
  expect((await next(run)).ready[0]).toMatchObject({
    id: 'rounds/review',
    round: 2,
    inputs: { head: repaired },
  })
  await record(run, 'rounds/review', { ...REVIEWED, reviewedHead: repaired })
  expect((await next(run)).ready[0]).toMatchObject({
    id: 'gate',
    inputs: { reviewedHead: repaired },
  })
})

describe('declarative loop exit', () => {
  it('gives a granted convergence window its own baseline (#761)', async () => {
    const run = {
      ...open(),
      evaluateUntil: async ({ history }: { history: readonly unknown[] }) => history.length >= 3,
    }
    const source = {
      file: 'workflows/quick.yaml',
      text: `version: 1
name: quick
steps:
  rounds:
    kind: loop
    until:
      step: review
      condition:
        - prompt: Escalate after four reviews with the same blocking finding count.
          do: escalate
      max: 9
      on-max: escalate
    steps:
      review: { kind: review, escalate: { failed: continue } }
      fix: { kind: fix }
`,
    }
    const findings = [{ id: 'a', severity: 'Major', title: 'gap', blocking: true }]
    const failedReview = {
      status: 'failed',
      summary: 'gap',
      verdict: 'changes-requested',
      reportPath: '.pair/working/reviews/report.md',
      reviewedHead: HEAD,
      findings,
    }
    const fixed = {
      status: 'ok',
      summary: 'fixed',
      head: HEAD,
      resolutions: [{ id: 'a', status: 'resolved', reason: 'fixed' }],
    }

    await start(run, source, { card: '627' })
    for (const round of [1, 2, 3, 4, 5, 6, 7, 8]) {
      if (round === 5) await start(run, source, { card: '627', moreRounds: 5 })
      expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/review', round })
      await record(run, 'rounds/review', failedReview)
      if (round === 4 || round === 8) {
        expect((await next(run)).run).toBe('parked')
        expect(stateOf(run).steps.rounds.reason).toBe('loop-condition')
      } else {
        expect((await next(run)).ready[0]).toMatchObject({ id: 'rounds/fix', round })
        await record(run, 'rounds/fix', fixed)
      }
    }
    expect(stateOf(run).loops.rounds.untilHistory).toHaveLength(8)
  })

  it.each([
    { matched: true, approved: true },
    { matched: false, approved: true },
    { matched: false, approved: false },
  ])(
    'evaluates the last round before the limit and can park early (%s)',
    async ({ matched, approved }) => {
      const calls: unknown[] = []
      const run = {
        ...open(),
        evaluateUntil: async (context: unknown) => {
          calls.push(context)
          return matched
        },
      }
      const source = {
        file: 'workflows/quick.yaml',
        text: `version: 1
name: quick
steps:
  rounds:
    kind: loop
    until:
      step: check
      condition:
        - when: { output: verdict, equals: approved }
          do: complete
        - prompt: Should the loop pause?
          do: escalate
      max: 2
      on-max: fail
    steps:
      check: { kind: review }
`,
      }
      const rejected = {
        status: 'failed',
        summary: 'not approved',
        verdict: 'changes-requested',
        reportPath: '.pair/working/reviews/report.md',
        reviewedHead: HEAD,
        findings: [{ id: 'F1', severity: 'Major', title: 'gap', blocking: true }],
      }
      await start(run, source, { card: '627' })
      expect((await next(run)).ready[0]?.id).toBe('rounds/check')
      await record(run, 'rounds/check', rejected)
      expect(calls).toHaveLength(1)
      if (matched) {
        expect(await next(run)).toEqual({ ready: [], run: 'parked' })
        await start(run, source, { card: '627', moreRounds: 1 })
      }
      expect((await next(run)).ready[0]?.id).toBe('rounds/check')
      await record(run, 'rounds/check', approved ? REVIEWED : rejected)
      expect(await next(run)).toEqual({ ready: [], run: approved ? 'done' : 'failed' })
      expect(calls).toHaveLength(approved ? 1 : 2)
    },
  )
})

describe('#752 T-1 bounded validation return', () => {
  const source = {
    file: 'delivery.yaml',
    text: `version: 1
name: delivery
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
  align:
    kind: generic
    skill: my-skill
    return: { step: rounds, max: 1, on-max: fail }
`,
  }
  const failedReview = {
    ...REVIEWED,
    status: 'failed',
    verdict: 'changes-requested',
    findings: [{ id: 'a', severity: 'Major', title: 'gap', blocking: true, origin: 'new' }],
  }
  const fixed = { status: 'ok', summary: 'fixed', head: HEAD, resolutions: [] }
  const aligned = { status: 'ok', summary: 'updated' }

  async function readyForAlignment(spendFix: boolean) {
    const run = open()
    await start(run, source, { card: '627' })
    expect((await next(run)).ready[0]?.id).toBe('implement')
    await record(run, 'implement', IMPLEMENTED)
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    if (spendFix) {
      await record(run, 'rounds/review', failedReview)
      expect((await next(run)).ready[0]?.id).toBe('rounds/fix')
      await record(run, 'rounds/fix', fixed)
      expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    }
    await record(run, 'rounds/review', REVIEWED)
    expect((await next(run)).ready[0]?.id).toBe('align')
    return run
  }

  it('does not retry alignment beyond its launch limit (F4, AC6)', async () => {
    const run = open()
    await start(
      run,
      {
        ...source,
        text: source.text.replace('skill: my-skill', 'skill: my-skill\n    retries: 1'),
      },
      { card: '627' },
    )
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'rounds/review', REVIEWED)
    const launch = (await next(run)).ready[0]!
    const retry = await recordFault(run, launch, {
      kind: 'crash',
      detail: 'crash',
      exitCode: 1,
      signal: null,
      elapsedMs: 1,
      stderrTail: [],
    })
    expect(retry).toBeUndefined()
  })

  it('charges a permitted alignment retry before launch (F4, AC6)', async () => {
    const run = open()
    const text = source.text
      .replace('skill: my-skill', 'skill: my-skill\n    retries: 1')
      .replace('max: 1, on-max', 'max: 2, on-max')
    await start(run, { ...source, text }, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'rounds/review', REVIEWED)
    const launch = (await next(run)).ready[0]!
    expect(
      await recordFault(run, launch, {
        kind: 'crash',
        detail: 'crash',
        exitCode: 1,
        signal: null,
        elapsedMs: 1,
        stderrTail: [],
      }),
    ).toMatchObject({ attempt: 2 })
    expect(JSON.parse(run.files.readFileSync(`${DIR}/state.json`)).returns.align).toBe(2)
  })

  it('does not retry a fix beyond its launch limit (F4, AC6)', async () => {
    const run = open()
    const text = source.text.replace('fix: { kind: fix }', 'fix: { kind: fix, retries: 1 }')
    await start(run, { ...source, text }, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'rounds/review', failedReview)
    await next(run)
    await record(run, 'rounds/fix', fixed)
    await next(run)
    await record(run, 'rounds/review', REVIEWED)
    await next(run)
    await record(run, 'align', aligned)
    await next(run)
    await record(run, 'rounds/review', failedReview)
    const fix = (await next(run)).ready[0]!
    expect(
      await recordFault(run, fix, {
        kind: 'crash',
        detail: 'crash',
        exitCode: 1,
        signal: null,
        elapsedMs: 1,
        stderrTail: [],
      }),
    ).toBeUndefined()
  })

  it('returns to validation and preserves spent fixes after resume (AC1, AC6)', async () => {
    const run = await readyForAlignment(true)
    await record(run, 'align', aligned)
    expect((await start(run, source, { card: '627' })).status).toBe('resumed')
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    await record(run, 'rounds/review', failedReview)
    expect((await next(run)).ready[0]?.id).toBe('rounds/fix')
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    await record(run, 'rounds/review', failedReview)
    expect((await next(run)).run).toBe('failed')
  })

  it('allows a fresh review after the last fix and stops at the return limit (AC6)', async () => {
    const run = await readyForAlignment(false)
    await record(run, 'align', aligned)
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    await record(run, 'rounds/review', failedReview)
    expect((await next(run)).ready[0]?.id).toBe('rounds/fix')
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    await record(run, 'rounds/review', failedReview)
    expect((await next(run)).ready[0]?.id).toBe('rounds/fix')
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    await record(run, 'rounds/review', REVIEWED)
    expect(await next(run)).toMatchObject({ ready: [], run: 'failed' })
  })

  it('stops before another alignment after resume at the allowance limit (AC6)', async () => {
    const run = await readyForAlignment(false)
    await record(run, 'align', aligned)
    expect((await start(run, source, { card: '627' })).status).toBe('resumed')
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    await record(run, 'rounds/review', REVIEWED)
    expect(await next(run)).toMatchObject({ ready: [], run: 'failed' })
  })

  it('preserves spent fixes and alignment allowance through explicit replay (AC6)', async () => {
    const run = await readyForAlignment(true)
    await record(run, 'align', aligned)
    await start(run, source, { card: '627', replay: { from: 'rounds', inputs: {} } })
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    await record(run, 'rounds/review', failedReview)
    expect((await next(run)).ready[0]?.id).toBe('rounds/fix')
    await record(run, 'rounds/fix', fixed)
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    await record(run, 'rounds/review', failedReview)
    expect(await next(run)).toMatchObject({ ready: [], run: 'failed' })
  })

  it('charges an interrupted alignment before resume can launch another (AC6)', async () => {
    const run = await readyForAlignment(false)
    await start(run, source, { card: '627' })
    expect(await next(run)).toMatchObject({ ready: [], run: 'failed' })
  })

  it('charges an interrupted fix before resume can launch another (AC6)', async () => {
    const run = await readyForAlignment(true)
    await record(run, 'align', aligned)
    expect((await next(run)).ready[0]?.id).toBe('rounds/review')
    await record(run, 'rounds/review', failedReview)
    expect((await next(run)).ready[0]?.id).toBe('rounds/fix')
    // The second fix was launched but its result was lost on interruption.
    expect((await start(run, source, { card: '627' })).status).toBe('resumed')
    expect(await next(run)).toMatchObject({ ready: [], run: 'failed' })
  })

  it('advances on a validated declared output after an unchanged return (AC1, AC5)', async () => {
    const routed = {
      file: 'delivery.yaml',
      text: `version: 1
name: delivery
steps:
  implement: { kind: implement }
  review: { kind: review }
  gate: { kind: review }
  align:
    kind: generic
    skill: my-skill
    when: { output: gate.reportPath, is: [update-required] }
    return: { step: review, max: 2, on-max: fail, unchanged: gate }
`,
    }
    expect(
      validate(routed.text, routed.file, {
        skillExists: () => true,
        gateKeys: [],
        launchInputs: ['card'],
        isSafeText: () => true,
      }).errors,
    ).toEqual([])
    const run = open()
    await start(run, routed, { card: '627' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'review', REVIEWED)
    await next(run)
    await record(run, 'gate', { ...REVIEWED, reportPath: 'update-required' })
    await next(run)
    await record(run, 'align', { status: 'ok', summary: 'unchanged', result: 'unchanged' })
    expect((await next(run)).ready[0]?.id).toBe('gate')
    await record(run, 'gate', { ...REVIEWED, reportPath: 'passed' })
    expect(await next(run)).toMatchObject({ ready: [], run: 'done' })
  })

  it('does not persist undeclared generic output even for an invalid route (AC1)', async () => {
    const routed = {
      file: 'delivery.yaml',
      text: `version: 1
name: delivery
steps:
  gate: { kind: generic, skill: my-skill }
  align:
    kind: generic
    skill: my-skill
    when: { output: gate.unlisted, is: [update-required] }
`,
    }
    expect(
      validate(routed.text, routed.file, {
        skillExists: () => true,
        gateKeys: [],
        launchInputs: ['card'],
        isSafeText: () => true,
      }).errors.length,
    ).toBeGreaterThan(0)
    const run = open()
    await start(run, routed, { card: '627' })
    await next(run)
    await record(run, 'gate', { status: 'ok', summary: 'done', unlisted: 'update-required' })
    const state = JSON.parse(run.files.readFileSync(`${DIR}/state.json`))
    expect(state.steps.gate.outputs).not.toHaveProperty('unlisted')
  })

  it('rechecks the gate without review after unchanged and stops on repeated requirement (AC5)', async () => {
    const routed = {
      file: 'delivery.yaml',
      text: `version: 1
name: delivery
steps:
  implement: { kind: implement }
  review: { kind: review }
  gate: { kind: generic, skill: my-skill }
  align:
    kind: generic
    skill: my-skill
    return: { step: review, max: 2, on-max: fail, unchanged: gate }
`,
    }
    const run = open()
    await start(run, routed, { card: '627' })
    expect((await next(run)).ready[0]?.id).toBe('implement')
    await record(run, 'implement', IMPLEMENTED)
    expect((await next(run)).ready[0]?.id).toBe('review')
    await record(run, 'review', REVIEWED)
    expect((await next(run)).ready[0]?.id).toBe('gate')
    await record(run, 'gate', {
      status: 'ok',
      summary: 'update required',
      result: 'update-required',
    })
    expect((await next(run)).ready[0]?.id).toBe('align')
    await record(run, 'align', { status: 'ok', summary: 'unchanged', result: 'unchanged' })
    expect((await next(run)).ready[0]?.id).toBe('gate')
    await record(run, 'gate', {
      status: 'ok',
      summary: 'update required',
      result: 'update-required',
    })
    expect(await next(run)).toMatchObject({ ready: [], run: 'failed' })
  })
})

describe('index', () => {
  describe('alignment-dispatch', () => {
    // #752 AC3/AC4: the dispatched skill must return a routeable result; failures stop the run.
    const source = {
      file: 'alignment.yaml',
      text: `version: 1
name: alignment
steps:
  align: { kind: generic, skill: pair-capability-align-pr }
  revalidate:
    kind: generic
    skill: check
    when: { output: align.result, is: [updated] }
`,
    }

    describe('alignment dispatch envelope (#752)', () => {
      it.each([
        ['updated', 'ok', ['revalidate']],
        ['unchanged', 'ok', []],
        ['conflict', 'failed', []],
        ['error', 'failed', []],
      ])('accepts and routes %s through the dispatched result', async (outcome, status, ready) => {
        const run: RunDirectory = { files: createMemoryFiles(), dir: '/runs/752-dispatch' }
        await start(run, source, { card: '752' })
        const launch = (await next(run)).ready[0]!
        const message = buildMessage(launch, kindByName.generic, {
          style: 'instruction',
          isSafeText: () => true,
        })
        expect(message).toContain('pair-capability-align-pr')
        const final = `\`\`\`json\n${JSON.stringify({ status, summary: outcome, result: outcome })}\n\`\`\``
        const checked = checkAgentResult(final, kindByName.generic)
        expect(checked.valid).toBe(true)
        await record(run, 'align', checked.result, final)
        const after = await next(run)
        expect(after.ready.map(step => step.id)).toEqual(ready)
        if (status === 'failed') expect(after.run).not.toBe('running')
        if (outcome === 'unchanged')
          expect(after.skipped).toEqual([{ id: 'revalidate', kind: 'generic' }])
      })
    })
  })

  describe('base-update-route', () => {
    const workflow = {
      file: 'delivery.yaml',
      text: `version: 1
name: delivery
steps:
  gate: { kind: gate }
  align:
    kind: generic
    skill: align
    when: { output: gate.result, is: [update-required] }
  approve: { kind: approval }
`,
    }
    const facts = (over: Partial<FactReader> = {}): FactReader => ({
      ci: async () => 'green',
      head: async () => 'h1',
      reviewedHead: async () => 'h1',
      reviewApproved: async () => true,
      openPrerequisites: async () => [],
      baseUpdate: async () => 'current',
      ...over,
    })

    async function route(over: Partial<FactReader>) {
      const run: RunDirectory = { files: createMemoryFiles(), dir: '/runs/752' }
      await start(run, workflow, { card: '752' })
      await next(run)
      const result = await runGate(
        { checks: ['head-unchanged', 'ci-green', 'base-current'] },
        { registry: {}, run: async () => ({ code: 0, output: '' }), facts: facts(over) },
      )
      await record(run, 'gate', result)
      return { result, after: await next(run) }
    }

    describe('gate alignment route (#752 AC2)', () => {
      it('routes a required update to alignment', async () => {
        const { result, after } = await route({ baseUpdate: async () => 'required' })
        expect(result).toMatchObject({ status: 'ok', result: 'update-required' })
        expect(after.ready.map(step => step.id)).toEqual(['align'])
      })

      it('returns current explicitly', async () => {
        const { result } = await route({ baseUpdate: async () => 'current' })
        expect(result).toMatchObject({ status: 'ok', result: 'current' })
      })

      it('advances to approval when current', async () => {
        const { after } = await route({ baseUpdate: async () => 'current' })
        expect(after.skipped).toEqual([{ id: 'align', kind: 'generic' }])
        expect(after.ready.map(step => step.id)).toEqual(['approve'])
      })

      it.each([
        ['head moved', { head: async () => 'h2' }, 'failed', 'head-changed'],
        ['CI failed', { ci: async () => 'red' as const }, 'failed', 'ci-red'],
        [
          'policy unreadable',
          {
            baseUpdate: async (): Promise<'required'> => {
              throw new Error('unreadable')
            },
          },
          'blocked',
          'fact-unreadable',
        ],
      ])('%s stops before alignment', async (_label, over, status, reason) => {
        const { result, after } = await route({ baseUpdate: async () => 'required', ...over })
        expect(result).toMatchObject({ status, reason })
        expect(after.ready).toEqual([])
        expect(after.run).not.toBe('running')
      })
    })
  })

  describe('needs', () => {
    const FAN = `version: 1
name: fan
steps:
  implement:
    kind: implement
  review-a:
    kind: review
    needs: [implement]
  review-b:
    kind: review
    needs: [implement]
  fix:
    kind: fix
    needs: [review-a, review-b]
`
    const SOURCE = { text: FAN, file: 'workflows/fan.yaml' }
    const DIR = '/main/.pair/working/runs/fan-705'
    const HEAD = 'a'.repeat(40)
    const IMPLEMENTED = {
      status: 'ok',
      summary: 'PR opened',
      branch: 'feature/US-705-x',
      pr: 12,
      head: HEAD,
    }
    const reviewed = (finding: string) => ({
      status: 'ok',
      summary: 'reviewed',
      verdict: 'approved',
      reportPath: '.pair/working/reviews/report.md',
      reviewedHead: HEAD,
      findings: [{ id: finding, severity: 'Minor', title: 'note', blocking: false, origin: 'new' }],
    })

    async function open(): Promise<RunDirectory> {
      const run = { files: createMemoryFiles(), dir: DIR }
      await start(run, SOURCE, { card: '705' })
      return run
    }
    const stateOf = (run: RunDirectory) =>
      JSON.parse(run.files.readFileSync(`${DIR}/state.json`)) as {
        steps: Record<string, { state: string }>
      }
    const idsOf = (launches: readonly { id: string }[]) => launches.map(launch => launch.id)

    describe('#705 AC-2 next returns every ready step', () => {
      it('returns both reviewers once implement settles, each written running', async () => {
        const run = await open()
        await next(run)
        await record(run, 'implement', IMPLEMENTED)
        const launched = await next(run)
        expect(idsOf(launched.ready)).toEqual(['review-a', 'review-b'])
        expect(stateOf(run).steps).toMatchObject({
          'review-a': { state: 'running' },
          'review-b': { state: 'running' },
          fix: { state: 'pending' },
        })
      })

      it('does not return a step already in flight in this process', async () => {
        const run = await open()
        await next(run)
        await record(run, 'implement', IMPLEMENTED)
        const launched = await next(run, undefined, [], { inFlight: new Set(['review-a']) })
        expect(idsOf(launched.ready)).toEqual(['review-b'])
      })

      it('holds the join until every needed step settles', async () => {
        const run = await open()
        await next(run)
        await record(run, 'implement', IMPLEMENTED)
        await next(run)
        await record(run, 'review-a', reviewed('a1'))
        const waiting = await next(run, undefined, [], { inFlight: new Set(['review-b']) })
        expect(waiting).toMatchObject({ ready: [], run: 'running' })
        await record(run, 'review-b', reviewed('b1'))
        expect(idsOf((await next(run)).ready)).toEqual(['fix'])
      })
    })

    describe('#705 AC-4 a stop ends the run after siblings finish', () => {
      it('launches nothing new and ends failed once the sibling is recorded', async () => {
        const run = await open()
        await next(run)
        await record(run, 'implement', IMPLEMENTED)
        await next(run)
        await record(run, 'review-a', {
          status: 'failed',
          summary: 'broke',
          reason: 'invalid-result',
        })
        expect(await next(run, undefined, [], { inFlight: new Set(['review-b']) })).toMatchObject({
          ready: [],
          run: 'running',
        })
        await record(run, 'review-b', reviewed('b1'))
        expect(await next(run)).toMatchObject({ ready: [], run: 'failed' })
      })
    })

    describe('#705 AC-5 a step receives the outputs of the steps it needs', () => {
      it('concatenates findings of unordered reviewers, each id prefixed by its step', async () => {
        const run = await open()
        await next(run)
        await record(run, 'implement', IMPLEMENTED)
        await next(run)
        await record(run, 'review-a', reviewed('x'))
        await record(run, 'review-b', reviewed('x'))
        const [fix] = (await next(run)).ready
        expect(fix?.inputs['findings']).toEqual([
          expect.objectContaining({ id: 'review-a/x' }),
          expect.objectContaining({ id: 'review-b/x' }),
        ])
        expect(fix?.inputs).toMatchObject({ pr: 12, head: HEAD })
      })
    })

    describe('#705 AC-6 an interrupted parallel step launches again', () => {
      it('relaunches every step left running, and only those', async () => {
        const run = await open()
        await next(run)
        await record(run, 'implement', IMPLEMENTED)
        await next(run)
        await record(run, 'review-a', reviewed('a1'))
        expect(idsOf((await next(run)).ready)).toEqual(['review-b'])
      })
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

  describe('supervisor', () => {
    const dir = '/main/.pair/working/runs/quick-737'
    const source = {
      file: 'workflows/quick.yaml',
      text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }
steps:
  build:
    kind: implement
    escalate: { blocked: stop, failed: stop }
`,
    }
    const blocked = { status: 'blocked', summary: 'dirty worktree', reason: 'dirty' }

    describe('#737 T-2: supervisor before escalation and durable history', () => {
      it('supervises a watchdog stall before falling back to the step escalation (F-737-02)', async () => {
        const calls: string[] = []
        const run = {
          dir,
          files: createMemoryFiles(),
          supervise: async event => {
            calls.push(event.event)
          },
          observeOutcome: () => calls.push('escalate'),
        } satisfies RunDirectory
        await start(
          run,
          { ...source, text: source.text.replace('[blocked]', '[stall]') },
          { card: '737' },
        )
        const launch = (await next(run)).ready[0]!
        await recordFault(run, launch, { kind: 'idle', detail: 'watchdog timeout' })
        await record(run, launch.id, blocked)

        expect(calls).toEqual(['stall', 'escalate'])
      })

      it('supervises loop exhaustion before falling back to the loop escalation (F-737-02)', async () => {
        const calls: string[] = []
        const run = {
          dir,
          files: createMemoryFiles(),
          supervise: async event => {
            calls.push(event.event)
          },
          observeOutcome: outcome => calls.push(outcome.status),
        } satisfies RunDirectory
        await start(
          run,
          {
            file: source.file,
            text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [exhausted] }
steps:
  rounds:
    kind: loop
    until: check
    max: 1
    escalate: { exhausted: stop }
    steps:
      check: { kind: implement }
`,
          },
          { card: '737' },
        )
        const launch = (await next(run)).ready[0]!
        await record(run, launch.id, { status: 'failed', summary: 'check failed' })

        expect(calls).toEqual(['exhausted', 'exhausted'])
      })

      it('delivers a configured outcome before escalation, and logs the event and directive', async () => {
        const calls: string[] = []
        const events: unknown[] = []
        const directive = { do: 'park', note: 'needs attention' }
        const run = {
          dir,
          files: createMemoryFiles(),
          supervise: async (event: unknown) => {
            calls.push('supervise')
            events.push(event)
            return directive
          },
          observeOutcome: () => calls.push('escalate'),
        } satisfies RunDirectory
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)

        expect(calls[0]).toBe('supervise')
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({
          event: 'blocked',
          run: { id: 'quick-737', workflow: 'quick', card: '737', step: 'build', attempt: 1 },
          diagnosis: expect.anything(),
          history: [],
        })
        const lines = run.files
          .readFileSync(`${dir}/events.jsonl`)
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
        expect(lines).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ event: 'blocked' }),
            expect.objectContaining(directive),
          ]),
        )
      })

      it('does not call the supervisor for a status outside on', async () => {
        const supervise = vi.fn()
        const run = { dir, files: createMemoryFiles(), supervise } satisfies RunDirectory
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', { status: 'failed', summary: 'failed' })
        expect(supervise).not.toHaveBeenCalled()
        expect((await next(run)).run).toBe('failed')
      })

      it('rebuilds history from events.jsonl when resuming', async () => {
        const supervise = vi.fn().mockResolvedValue({ do: 'park', note: 'still blocked' })
        const run = { dir, files: createMemoryFiles(), supervise } satisfies RunDirectory
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)
        const prior = run.files
          .readFileSync(`${dir}/events.jsonl`)
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)
        expect(supervise).toHaveBeenCalledTimes(2)
        expect(supervise.mock.calls[1]?.[0]).toMatchObject({ history: prior, run: { attempt: 2 } })
      })
    })

    describe('#737 T-2: intervention boundaries', () => {
      it('keeps history valid when supervision returns no directive', async () => {
        const supervise = vi
          .fn()
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce({ do: 'park', note: 'stop' })
        const run = { dir, files: createMemoryFiles(), supervise } satisfies RunDirectory
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)
        const history = run.files
          .readFileSync(`${dir}/events.jsonl`)
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)
        expect(supervise.mock.calls[1]?.[0].history).toEqual(history)
      })

      it('persists the event before invoking the supervisor', async () => {
        const files = createMemoryFiles()
        let persisted: unknown
        const run: RunDirectory = {
          dir,
          files,
          supervise: async () => {
            persisted = JSON.parse(files.readFileSync(`${dir}/events.jsonl`).trim())
            expect(persisted).toEqual(expect.objectContaining({ event: 'blocked' }))
            expect(persisted).not.toHaveProperty('history')
            return { do: 'retry', note: 'fixed' }
          },
        }
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)
        expect(persisted).toMatchObject({ event: 'blocked', diagnosis: blocked })
      })

      it('does not apply stop escalation while the supervisor is intervening', async () => {
        const files = createMemoryFiles()
        let during: string | undefined
        const run: RunDirectory = {
          dir,
          files,
          supervise: async () => {
            during = (await next(run)).run
            return { do: 'retry', note: 'fixed' }
          },
        }
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)
        expect(during).toBe('running')
      })

      it('preserves events appended during supervision in the resumed history', async () => {
        const files = createMemoryFiles()
        const path = `${dir}/events.jsonl`
        const intervening = { do: 'wait', note: 'waiting for a repair' }
        const supervise = vi
          .fn()
          .mockImplementationOnce(async () => {
            await files.writeFile(
              path,
              `${files.readFileSync(path)}${JSON.stringify(intervening)}\n`,
            )
            return { do: 'retry', note: 'fixed' }
          })
          .mockResolvedValueOnce({ do: 'park', note: 'still blocked' })
        const run = { dir, files, supervise } satisfies RunDirectory
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)
        await start(run, source, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)
        expect(supervise.mock.calls[1]?.[0].history).toContainEqual(intervening)
      })
    })

    describe('#737 T-2: apply supervisor directives before escalation', () => {
      it('retries a blocked loop child in the same round (F-737-03)', async () => {
        const run = {
          dir,
          files: createMemoryFiles(),
          supervise: async () => ({ do: 'retry', note: 'fixed' }),
        } satisfies RunDirectory
        await start(
          run,
          {
            file: source.file,
            text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }
steps:
  rounds:
    kind: loop
    until: work
    max: 1
    on-max: escalate
    steps:
      work: { kind: implement, escalate: { blocked: continue } }
`,
          },
          { card: '737' },
        )
        const first = await next(run)
        await record(run, first.ready[0]!.id, blocked)
        const retry = await next(run)
        expect(retry.ready[0]).toMatchObject({ id: first.ready[0]!.id, attempt: 2 })
      })
      it('continues to the next loop round after a blocked last child (F-737-13)', async () => {
        const run = {
          dir,
          files: createMemoryFiles(),
          supervise: async () => ({ do: 'continue', note: 'proceed' }),
        } satisfies RunDirectory
        await start(
          run,
          {
            file: source.file,
            text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }
steps:
  rounds:
    kind: loop
    until: work
    max: 2
    on-max: escalate
    steps:
      work: { kind: implement, escalate: { blocked: stop } }
`,
          },
          { card: '737' },
        )
        const first = await next(run)
        await record(run, first.ready[0]!.id, blocked)
        expect((await next(run)).ready[0]).toMatchObject({ id: first.ready[0]!.id })
      })
      it('continues to the next child in the same round (F-737-15)', async () => {
        const run = {
          dir,
          files: createMemoryFiles(),
          supervise: async () => ({ do: 'continue', note: 'proceed' }),
        } satisfies RunDirectory
        await start(
          run,
          {
            file: source.file,
            text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [failed] }
steps:
  rounds:
    kind: loop
    until: check
    max: 2
    on-max: escalate
    steps:
      prepare: { kind: implement }
      check: { kind: implement }
`,
          },
          { card: '737' },
        )
        const first = await next(run)
        await record(run, first.ready[0]!.id, { status: 'failed', outputs: {} })
        expect((await next(run)).ready[0]?.id).toBe('rounds/check')
      })
      const twoSteps = {
        ...source,
        text: `${source.text}  later: { kind: implement }\n`,
      }

      it('retries the blocked step instead of applying stop escalation', async () => {
        const observeOutcome = vi.fn()
        const run = {
          dir,
          files: createMemoryFiles(),
          supervise: async () => ({ do: 'retry', note: 'fixed' }),
          observeOutcome,
        } satisfies RunDirectory
        await start(run, twoSteps, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)

        expect((await next(run)).ready[0]).toMatchObject({ id: 'build', attempt: 2 })
        expect(observeOutcome).not.toHaveBeenCalled()
      })

      it('continues to the next step instead of applying stop escalation', async () => {
        const observeOutcome = vi.fn()
        const run = {
          dir,
          files: createMemoryFiles(),
          supervise: async () => ({ do: 'continue', note: 'proceed' }),
          observeOutcome,
        } satisfies RunDirectory
        await start(run, twoSteps, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)

        expect((await next(run)).ready[0]?.id).toBe('later')
        expect(observeOutcome).not.toHaveBeenCalled()
      })

      it.each(['review', 'gate', 'approval'])('refuses to skip a %s step', async kind => {
        const protectedSource = {
          ...source,
          text:
            source.text.replace(
              'kind: implement',
              `kind: ${kind}${kind === 'gate' ? '\n    with: { checks: [head-unchanged] }' : ''}`,
            ) + '  later: { kind: implement }\n',
        }
        const observeOutcome = vi.fn()
        const run = {
          dir,
          files: createMemoryFiles(),
          supervise: async () => ({ do: 'continue', note: 'proceed' }),
          observeOutcome,
        } satisfies RunDirectory
        await start(run, protectedSource, { card: '737' })
        await next(run)
        await record(run, 'build', blocked)
        expect((await next(run)).ready.some(step => step.id === 'later')).toBe(false)
        expect(observeOutcome).toHaveBeenCalled()
      })
    })
  })

  describe('when', () => {
    const DIR = '/main/.pair/working/runs/quick-680'
    const H = 'a'.repeat(40)
    const IMPLEMENTED = { status: 'ok', summary: 'x', branch: 'b', pr: 1, head: H }
    const REVIEWED = (verdict: string) => ({
      status: 'ok',
      summary: 'x',
      verdict,
      reportPath: '.pair/working/reviews/report.md',
      reviewedHead: H,
      findings: [],
    })
    const open = (): RunDirectory => ({ files: createMemoryFiles(), dir: DIR })
    const states = (run: RunDirectory) =>
      Object.fromEntries(
        Object.entries(
          JSON.parse(run.files.readFileSync(`${DIR}/state.json`)).steps as Record<
            string,
            { state: string }
          >,
        ).map(([id, s]) => [id, s.state]),
      )
    const labels =
      (...l: string[]) =>
      async () => ({ labels: l })

    const FLAT = `version: 1
name: quick
steps:
  implement: { kind: implement }
  approve:
    kind: approval
    when: { has: [risk:red] }
  review: { kind: review }
`

    describe('when on card facts (#680 AC-6)', () => {
      it('skips the step when the card does not match at that moment, and goes on', async () => {
        const run = open()
        await start(run, { text: FLAT, file: 'workflows/quick.yaml' }, { card: '680' })
        await next(run, labels())
        await record(run, 'implement', IMPLEMENTED)
        const after = await next(run, labels('risk:green'))
        expect(after.skipped).toEqual([{ id: 'approve', kind: 'approval' }])
        expect(after.ready.map(s => s.id)).toEqual(['review'])
        expect(states(run).approve).toBe('skipped')
      })
      it('runs the step when the card matches', async () => {
        const run = open()
        await start(run, { text: FLAT, file: 'workflows/quick.yaml' }, { card: '680' })
        await next(run, labels())
        await record(run, 'implement', IMPLEMENTED)
        const after = await next(run, labels('risk:red'))
        expect(after.ready.map(s => s.id)).toEqual(['approve'])
        expect(after.skipped).toBeUndefined()
      })
    })

    const QUICK = `version: 1
name: quick
steps:
  implement: { kind: implement }
  review: { kind: review, on-failed: continue }
  fix:
    kind: fix
    when: { output: review.verdict, is: [changes-requested] }
`

    describe('when on an output (#680 AC-9)', () => {
      const afterReview = async (result: object) => {
        const run = open()
        await start(run, { text: QUICK, file: 'workflows/quick.yaml' }, { card: '680' })
        await next(run)
        await record(run, 'implement', IMPLEMENTED)
        await next(run)
        await record(run, 'review', result)
        return { run, after: await next(run) }
      }
      it('skips the step when the output is not in the list', async () => {
        const { run, after } = await afterReview(REVIEWED('approved'))
        expect(after).toMatchObject({ run: 'done', skipped: [{ id: 'fix', kind: 'fix' }] })
        expect(states(run).fix).toBe('skipped')
      })
      it('runs the step when the producer failed and returned no such output', async () => {
        const { after } = await afterReview({
          status: 'failed',
          summary: 'crashed',
          reason: 'crash',
        })
        expect(after.ready.map(s => s.id)).toEqual(['fix'])
      })
      it('runs the step when the output is in the list', async () => {
        const { after } = await afterReview({
          ...REVIEWED('changes-requested'),
          status: 'failed',
          reason: 'blocking',
        })
        expect(after.ready.map(s => s.id)).toEqual(['fix'])
      })
    })

    describe('when on a step status (#728 AC-11, AC-12)', () => {
      const workflow = (accepted: string, producer = 'on-failed: continue') => ({
        file: 'workflows/quick.yaml',
        text: `version: 1
name: quick
steps:
  implement: { kind: implement, ${producer} }
  implement-strong:
    kind: implement
    when: { output: implement.status, is: [${accepted}] }
`,
      })
      const FAILED = { status: 'failed', summary: 'crashed', reason: 'crash' }
      const afterImplement = async (result: object, accepted: string, policy?: string) => {
        const run = open()
        await start(run, workflow(accepted, policy), { card: '728' })
        await next(run)
        await record(run, 'implement', result)
        return { run, after: await next(run) }
      }

      it.each([
        ['on-failed: continue', FAILED],
        ['escalate: { failed: continue }', FAILED],
        ['escalate: { blocked: continue }', { ...FAILED, status: 'blocked' }],
        ['escalate: { needs-decision: continue }', { ...FAILED, status: 'needs-decision' }],
      ])(
        'starts the retry after a matching continued outcome with %s (#728 AC-5)',
        async (policy, result) => {
          const { run, after } = await afterImplement(result, result.status, policy)
          expect(after.ready.map(step => step.id)).toEqual(['implement-strong'])
          expect(states(run).implement).toBe(result.status)
        },
      )

      it.each([
        ['ok', IMPLEMENTED, 'failed'],
        ['failed', FAILED, 'ok'],
      ])(
        'skips when the producer is %s and the condition expects another status',
        async (_, result, accepted) => {
          const { after } = await afterImplement(result, accepted)
          expect(after).toMatchObject({
            run: 'done',
            ready: [],
            skipped: [{ id: 'implement-strong', kind: 'implement' }],
          })
        },
      )

      it('skips the consumer when the producer is skipped even if the condition lists skipped', async () => {
        const run = open()
        await start(run, workflow('failed, skipped', 'when: { has: [risk:red] }'), { card: '728' })
        expect(await next(run, labels('risk:green'))).toMatchObject({
          run: 'done',
          ready: [],
          skipped: [
            { id: 'implement', kind: 'implement' },
            { id: 'implement-strong', kind: 'implement' },
          ],
        })
      })
    })

    const LOOP = `version: 1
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
      fix:
        kind: fix
        when: { has: [risk:red] }
`

    describe('when inside a loop (#680 AC-6)', () => {
      it('a skipped last child closes the round and the next round starts', async () => {
        const run = open()
        await start(run, { text: LOOP, file: 'workflows/quick.yaml' }, { card: '680' })
        await next(run)
        await record(run, 'implement', IMPLEMENTED)
        await next(run)
        await record(run, 'rounds/review', {
          ...REVIEWED('changes-requested'),
          status: 'failed',
          reason: 'blocking',
        })
        const after = await next(run, labels())
        expect(after.skipped).toEqual([{ id: 'rounds/fix', kind: 'fix' }])
        expect(after.ready.map(s => s.id)).toEqual(['rounds/review'])
      })
    })
  })
})
