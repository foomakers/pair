import { next, record, start, type RunDirectory } from '.'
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
