import { next, record, recordFault, start, type RunDirectory } from '.'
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
