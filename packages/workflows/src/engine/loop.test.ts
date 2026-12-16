import { closeRound } from './loop'
import { findingCountsOf, hashOf, next, record, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'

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

describe('#839 loop round reset', () => {
  it('AC-5: a new loop round drops the body outputs and keeps the history of executions', () => {
    const outer = {
      id: 'rounds',
      kind: 'loop',
      steps: [{ id: 'check', kind: 'generic' }],
    } as never
    const progress = closeRound(
      { state: { latest: {} }, outer, outputs: {} } as never,
      {
        steps: { 'rounds/check': { state: 'ok', outputs: { verdict: 'x' }, executions: 2 } },
        loops: { rounds: { round: 1, max: 3 } },
      } as never,
    )
    expect(progress.steps['rounds/check']).toEqual({ state: 'pending', executions: 2 })
    expect(progress.loops?.['rounds']?.round).toBe(2)
  })
})

