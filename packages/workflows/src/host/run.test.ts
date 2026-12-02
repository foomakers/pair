import { runSteps, type StepEvent, type WorkflowHost } from '.'
import { start, type StepLaunch } from '../engine'
import { createMemoryFiles } from '../engine/memory-files'

const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
  review:
    kind: review
`
const SOURCE = { text: QUICK, file: 'quick.yaml' }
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

const REVIEWED = fenced({
  status: 'ok',
  summary: 'approved',
  verdict: 'approved',
  reportPath: '.pair/working/reviews/report.md',
  reviewedHead: HEAD,
  findings: [],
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

describe('runSteps: a linear run (AC-1)', () => {
  it('runs the steps in file order, reports each outcome and leaves every step ok', async () => {
    const { host, events, launched } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => REVIEWED,
    })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })

    const outcome = await runSteps(host, DIR)

    expect(outcome.run).toBe('done')
    expect(launched.map(one => one.step)).toEqual(['implement', 'review'])
    expect(launched[1]?.message).toContain('- pr: 12')
    expect(events).toEqual([
      { step: 'implement', kind: 'implement', state: 'running' },
      { step: 'implement', kind: 'implement', state: 'ok', summary: 'PR opened' },
      { step: 'review', kind: 'review', state: 'running' },
      { step: 'review', kind: 'review', state: 'ok', summary: 'approved' },
    ])
    expect(statesOf(host)).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('stops at the step that fails and launches nothing after it', async () => {
    const { host, launched } = fakeHost({
      'pair-process-implement': () =>
        fenced({ status: 'failed', summary: 'gate red', reason: 'quality-gate' }),
      'pair-process-review': () => REVIEWED,
    })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })

    expect(await runSteps(host, DIR)).toEqual({
      run: 'failed',
      last: {
        step: 'implement',
        kind: 'implement',
        state: 'failed',
        summary: 'gate red',
        reason: 'quality-gate',
      },
    })
    expect(launched.map(one => one.step)).toEqual(['implement'])
    expect(statesOf(host)).toEqual({ implement: 'failed', review: 'pending' })
  })
})

describe('runSteps: results and resume (AC-4, AC-6)', () => {
  it.each([
    ['a final message with no result', () => 'All done.', 'invalid-result'],
    ['an agent that died or timed out', () => undefined, 'no-result'],
  ] as const)('fails the step on %s', async (_name, skill, reason) => {
    const { host } = fakeHost({ 'pair-process-implement': skill })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })
    const outcome = await runSteps(host, DIR)
    expect(outcome.run).toBe('failed')
    expect(outcome.last).toMatchObject({ step: 'implement', state: 'failed', reason })
  })

  it('reports the reason and the detail of a result that breaks the contract', async () => {
    const { host, events } = fakeHost({ 'pair-process-implement': () => 'All done.' })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })
    await runSteps(host, DIR)
    expect(events[1]).toEqual({
      step: 'implement',
      kind: 'implement',
      state: 'failed',
      summary: 'the final message carries no implement result',
      reason: 'invalid-result',
      detail: 'no fenced json block in the final message',
    })
  })

  it.each([
    ['a valid result', IMPLEMENTED, 'done', 'ok'],
    ['no result', 'All done.', 'failed', 'failed'],
  ] as const)(
    '#702 AC-7: an external skill with %s routes through the step contract',
    async (_name, final, run, state) => {
      const { host } = fakeHost({ 'implement-spec': () => final })
      const text =
        'version: 1\nname: quick\nsteps:\n  implement: { kind: implement, skill: implement-spec }\n'
      await start({ files: host.files, dir: DIR }, { text, file: 'quick.yaml' }, { card: '627' })
      expect((await runSteps(host, DIR)).run).toBe(run)
      expect(statesOf(host)).toEqual({ implement: state })
    },
  )

  it('runs for a host that listens to no event', async () => {
    const { host } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => REVIEWED,
    })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })
    const silent: WorkflowHost = {
      files: host.files,
      style: host.style,
      isSafeText: host.isSafeText,
      launch: host.launch,
    }
    expect((await runSteps(silent, DIR)).run).toBe('done')
  })

  it.each(['blocked', 'needs-decision'])(
    '#728 AC-1: records %s in state and telemetry, then resumes at the stopped step',
    async status => {
      const answers = [fenced({ status, summary: 'waiting' }), REVIEWED]
      const { host, launched } = fakeHost({
        'pair-process-implement': () => IMPLEMENTED,
        'pair-process-review': () => answers.shift(),
      })
      const run = { files: host.files, dir: DIR }
      await start(run, SOURCE, { card: '627' })
      const outcome = await runSteps(host, DIR, {
        host: 'pair-run',
        settings: () => ({ engine: 'claude' }),
      })

      expect.soft(statesOf(host)).toEqual({ implement: 'ok', review: status })
      const records = host.files
        .readFileSync(`${DIR}/telemetry.jsonl`)
        .trimEnd()
        .split('\n')
        .map(line => JSON.parse(line))
      expect
        .soft(records)
        .toContainEqual(expect.objectContaining({ type: 'step', step: 'review', status }))
      expect(outcome.run).toBe('parked')

      await start(run, SOURCE, { card: '627' })
      expect((await runSteps(host, DIR)).run).toBe('done')
      expect(launched.map(one => one.step)).toEqual(['implement', 'review', 'review'])
    },
  )

  it.each(['exhausted', 'skipped', 'needs-human', 'unknown'])(
    '#728 AC-2: rejects a step result of %s and retries it on resume',
    async status => {
      const answers = [fenced({ status, summary: 'invalid status' }), IMPLEMENTED]
      const { host, launched } = fakeHost({
        'pair-process-implement': () => answers.shift(),
        'pair-process-review': () => REVIEWED,
      })
      const run = { files: host.files, dir: DIR }
      await start(run, SOURCE, { card: '627' })

      const outcome = await runSteps(host, DIR)
      expect(outcome.run).toBe('failed')
      expect(outcome.last).toMatchObject({
        step: 'implement',
        state: 'failed',
        reason: 'invalid-result',
        detail: `status: unknown value "${status}"`,
      })
      expect(statesOf(host)).toEqual({ implement: 'failed', review: 'pending' })

      await start(run, SOURCE, { card: '627' })
      expect((await runSteps(host, DIR)).run).toBe('done')
      expect(launched.map(one => one.step)).toEqual(['implement', 'implement', 'review'])
    },
  )

  it('leaves an interrupted step running on disk and runs it again at the next launch', async () => {
    const answers: FakeSkill[] = [() => Promise.reject(new Error('interrupted')), () => IMPLEMENTED]
    const { host, launched } = fakeHost({
      'pair-process-implement': (step, message) => (answers.shift() as FakeSkill)(step, message),
      'pair-process-review': () => REVIEWED,
    })
    const run = { files: host.files, dir: DIR }
    await start(run, SOURCE, { card: '627' })
    await expect(runSteps(host, DIR)).rejects.toThrow('interrupted')
    expect(statesOf(host)).toEqual({ implement: 'running', review: 'pending' })

    await start(run, SOURCE, { card: '627' })
    expect((await runSteps(host, DIR)).run).toBe('done')
    expect(launched.map(one => one.step)).toEqual(['implement', 'implement', 'review'])
  })

  it('fails a step whose inputs are not safe to hand to an agent, without launching it', async () => {
    const { host, launched } = fakeHost({ 'pair-process-implement': () => IMPLEMENTED })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627`rm' })
    const outcome = await runSteps(host, DIR)
    expect(outcome.last).toMatchObject({ state: 'failed', reason: 'unsafe-value' })
    expect(launched).toEqual([])
  })
})

describe('#703 AC-4/AC-6: fan-out', () => {
  const source = {
    file: 'discovery-test.yaml',
    text: `version: 1
name: discovery-test
steps:
  discover: { kind: brainstorm }
  refine: { kind: generic, skill: my-skill, each: cards }
`,
  }

  it.each([
    [['21', '22'], ['21', '22'], 'ok'],
    [[], [], 'skipped'],
  ] as const)(
    'runs once per produced card, or skips an empty selection',
    async (cards, expected, state) => {
      const files = createMemoryFiles()
      const launched: string[] = []
      const host: WorkflowHost = {
        files,
        style: 'slash',
        isSafeText: () => true,
        readResultFacts: async () => ({
          root: '627',
          cards: cards.map(id => ({ id, ancestors: ['627'] })),
        }),
        launch: async step => {
          if (step.kind === 'brainstorm')
            return { final: fenced({ status: 'ok', summary: 'discovered', cards }) }
          launched.push(String(step.inputs.card))
          return { final: fenced({ status: 'ok', summary: 'refined' }) }
        },
      }
      await start({ files, dir: DIR }, source, { card: '627' })

      expect((await runSteps(host, DIR)).run).toBe('done')
      expect(launched).toEqual(expected)
      expect(statesOf(host).refine).toBe(state)
    },
  )
})

describe('runSteps: parallel steps (#705 AC-3, AC-4)', () => {
  const FANOUT = `version: 1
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
`
  const deferred = <T>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => (resolve = done))
    return { promise, resolve }
  }
  const settleTurns = async () => {
    for (let turn = 0; turn < 50; turn++) await new Promise(done => setImmediate(done))
  }

  it('launches both reviewers before either finishes, and ends done once both are recorded', async () => {
    const first = deferred<string>()
    const second = deferred<string>()
    const reviews = [first.promise, second.promise]
    const { host, launched } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => reviews.shift() as unknown as Promise<never>,
    })
    await start(
      { files: host.files, dir: DIR },
      { text: FANOUT, file: 'fan.yaml' },
      { card: '627' },
    )

    const outcome = runSteps(host, DIR)
    await settleTurns()
    expect(launched.map(one => one.step)).toEqual(['implement', 'review-a', 'review-b'])

    first.resolve(REVIEWED)
    second.resolve(REVIEWED)
    expect((await outcome).run).toBe('done')
    expect(statesOf(host)).toEqual({ implement: 'ok', 'review-a': 'ok', 'review-b': 'ok' })
  })

  it('launches nothing new after a stop and records the sibling before the run ends failed', async () => {
    const sibling = deferred<string>()
    const reviews = [
      fenced({ status: 'failed', summary: 'broke', reason: 'quality-gate' }),
      sibling.promise,
    ]
    const { host, launched } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => reviews.shift() as unknown as Promise<never>,
    })
    await start(
      { files: host.files, dir: DIR },
      { text: FANOUT, file: 'fan.yaml' },
      { card: '627' },
    )

    const outcome = runSteps(host, DIR)
    await settleTurns()
    expect(launched.map(one => one.step)).toEqual(['implement', 'review-a', 'review-b'])
    sibling.resolve(REVIEWED)
    expect((await outcome).run).toBe('failed')
    expect(statesOf(host)).toEqual({ implement: 'ok', 'review-a': 'failed', 'review-b': 'ok' })
  })

  it('keeps the sibling update when a parallel step escalates with a comment', async () => {
    const sibling = deferred<string>()
    const comments: string[] = []
    const { host } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': step =>
        step.id === 'review-b'
          ? (sibling.promise as Promise<never>)
          : (fenced({ status: 'failed', summary: 'broke', reason: 'quality-gate' }) as never),
    })
    const gate = deferred<void>()
    let held = false
    const files = host.files
    const withComment = {
      ...host,
      files: {
        ...files,
        // hold the escalation's instanceId write: the sibling records inside that window
        writeFile: async (path: string, content: string) => {
          if (!held && content.includes('"instanceId"')) {
            held = true
            await gate.promise
          }
          return files.writeFile(path, content)
        },
      },
      commentOnCard: async ({ body }: { body: string }) => void comments.push(body),
    }
    await start(
      { files: host.files, dir: DIR },
      {
        text: FANOUT.replace(
          '  review-a:\n    kind: review',
          '  review-a:\n    kind: review\n    escalate: { failed: { do: stop, comment: Broke } }',
        ),
        file: 'fan.yaml',
      },
      { card: '627' },
    )

    const outcome = runSteps(withComment, DIR)
    await settleTurns()
    sibling.resolve(REVIEWED)
    await settleTurns()
    gate.resolve()
    expect((await outcome).run).toBe('failed')
    expect(comments).toEqual(['Broke'])
    expect(statesOf(host)).toEqual({ implement: 'ok', 'review-a': 'failed', 'review-b': 'ok' })
  })

  it('keeps both updates when one sibling faults while the other records', async () => {
    const sibling = deferred<string>()
    let crashed = false
    const { host } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': step => {
        if (step.id === 'review-b') return sibling.promise as Promise<never>
        if (crashed) return REVIEWED
        crashed = true
        return undefined
      },
    })
    await start(
      { files: host.files, dir: DIR },
      {
        text: FANOUT.replace(
          '  review-a:\n    kind: review',
          '  review-a:\n    kind: review\n    retries: 1',
        ),
        file: 'fan.yaml',
      },
      { card: '627' },
    )

    const outcome = runSteps(host, DIR)
    sibling.resolve(REVIEWED)
    expect((await outcome).run).toBe('done')
    const state = JSON.parse(host.files.readFileSync(`${DIR}/state.json`)) as {
      steps: Record<string, { state: string; executions?: number }>
    }
    expect(state.steps['review-a']).toMatchObject({ state: 'ok', executions: 2 })
    expect(state.steps['review-b']?.state).toBe('ok')
  })

  it.each([
    [
      'parked',
      [fenced({ status: 'blocked', summary: 'wait', reason: 'needs-input' }), REVIEWED],
      'parked',
    ],
    [
      'failed outranks parked',
      [
        fenced({ status: 'blocked', summary: 'wait', reason: 'needs-input' }),
        fenced({ status: 'failed', summary: 'broke', reason: 'quality-gate' }),
      ],
      'failed',
    ],
  ])('ends %s once both siblings are recorded', async (_name, replies, run) => {
    const queue = [...replies]
    const { host } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => queue.shift() as string,
    })
    await start(
      { files: host.files, dir: DIR },
      { text: FANOUT, file: 'fan.yaml' },
      { card: '627' },
    )

    expect((await runSteps(host, DIR)).run).toBe(run)
    expect(statesOf(host)['review-b']).not.toBe('pending')
  })

  it('records overlapping step intervals in telemetry (AC-3)', async () => {
    const first = deferred<string>()
    const second = deferred<string>()
    const reviews = [first.promise, second.promise]
    const { host } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => reviews.shift() as unknown as Promise<never>,
    })
    await start(
      { files: host.files, dir: DIR },
      { text: FANOUT, file: 'fan.yaml' },
      { card: '627' },
    )
    let tick = 0
    const outcome = runSteps(host, DIR, {
      host: 'pair-run',
      settings: () => ({ engine: 'claude', model: 'm' }),
      now: () => new Date(1_000 * tick++),
    })
    await settleTurns()
    first.resolve(REVIEWED)
    second.resolve(REVIEWED)
    await outcome

    const [a, b] = host.files
      .readFileSync(`${DIR}/telemetry.jsonl`)
      .trimEnd()
      .split('\n')
      .map(
        line =>
          JSON.parse(line) as { type: string; step: string; startedAt: string; durationMs: number },
      )
      .filter(record => record.step === 'review-a' || record.step === 'review-b')
    const at = (r: NonNullable<typeof a>) => Date.parse(r.startedAt)
    expect(Math.max(at(a!), at(b!))).toBeLessThan(
      Math.min(at(a!) + a!.durationMs, at(b!) + b!.durationMs),
    )
  })
})
