import { hashOf, next, record, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'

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

describe('engine: a saved handoff with markdown (#874)', () => {
  it('hands it on with inert backticks, so a run failed before the fix can resume', async () => {
    const run = open()
    const text = QUICK.replace('kind: review\n', 'kind: review\n    context: handoff\n')
    await start(run, { ...SOURCE, text }, { card: '627' })
    await next(run)
    await record(run, 'implement', { ...IMPLEMENTED, handoff: 'Keep `--`.' })

    expect((await next(run)).ready[0]).toMatchObject({ id: 'review', handoff: "Keep '--'." })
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
    const pairRun = { host: 'pair-run', model: 'claude-sonnet-5-6', output: 'CLI result' } as const
    await record(run, 'implement', IMPLEMENTED, pairRun)
    expect((await next(run)).ready[0]).toMatchObject({ id: 'review', attempt: 1 })

    const resumed = { dir: run.dir, files: run.files }
    expect(await start(resumed, SOURCE, { card: '627' })).toMatchObject({ status: 'resumed' })
    expect((await next(resumed)).ready[0]).toMatchObject({ id: 'review', attempt: 2 })
    const session = { host: 'session', model: 'claude-opus-5-6', output: 'Session result' } as const
    await record(resumed, 'review', REVIEWED, session)

    expect((await next(resumed)).run).toBe('done')
    expect(stateOf(resumed).steps).toMatchObject({
      implement: { state: 'ok', executions: 1, host: 'pair-run', model: 'claude-sonnet-5-6' },
      review: { state: 'ok', executions: 2, host: 'session', model: 'claude-opus-5-6' },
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
      expect(after.skipped).toMatchObject([{ id: 'approve', kind: 'approval' }])
      expect(after.ready.map(s => s.id)).toEqual(['review'])
      expect(states(run).approve).toBe('skipped')
    })
    it('#918 AC2 918-R2-1: clears a retry wait when its condition now skips', async () => {
      const run = open()
      await start(run, { text: FLAT, file: 'workflows/quick.yaml' }, { card: '680' })
      await next(run, labels())
      await record(run, 'implement', IMPLEMENTED)
      const path = `${DIR}/state.json`
      const saved = JSON.parse(run.files.readFileSync(path))
      saved.steps.approve = {
        state: 'pending',
        executions: 2,
        waitingForRetry: { attempt: 2, at: '2026-01-01T00:00:00.000Z' },
      }
      await run.files.writeFile(path, JSON.stringify(saved))
      await next(run, labels('risk:green'))
      const skipped = JSON.parse(run.files.readFileSync(path)).steps.approve
      expect(skipped.state).toBe('skipped')
      expect(skipped.executions).toBe(2)
      expect(skipped.waitingForRetry).toBeUndefined()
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
    it('skips the step when the producer failed and returned no such output (unknown, AC-4/5)', async () => {
      const { after } = await afterReview({
        status: 'failed',
        summary: 'crashed',
        reason: 'crash',
      })
      expect(after.ready).toEqual([])
      expect(after.skipped).toMatchObject([{ id: 'fix', kind: 'fix' }])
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
      expect(after.skipped).toMatchObject([{ id: 'rounds/fix', kind: 'fix' }])
      expect(after.ready.map(s => s.id)).toEqual(['rounds/review'])
    })
  })
})
