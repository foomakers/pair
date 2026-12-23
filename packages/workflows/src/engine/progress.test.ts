import {
  createMemoryFiles,
  frozenWorkflow,
  hashOf,
  progress,
  requireState,
  start,
  type RunStateFile,
  type Workflow,
} from '..'

const DIR = '/main/.pair/working/runs/progress-880'
const definition = (steps: string) => `version: 1\nname: progress\nsteps:\n${steps}`
const rounds = (exhausted: 'continue' | 'stop') =>
  definition(`  prepare: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 3
    escalate: { exhausted: ${exhausted} }
    steps:
      review: { kind: review }
      fix: { kind: fix }
`)

function savedRun(text: string, steps: RunStateFile['steps'], loops?: RunStateFile['loops']) {
  const state: RunStateFile = {
    schemaVersion: 1,
    workflow: { name: 'progress', hash: hashOf(text) },
    card: '880',
    steps,
    loops,
  }
  return {
    dir: DIR,
    files: createMemoryFiles({
      [`${DIR}/workflow.yaml`]: text,
      [`${DIR}/state.json`]: JSON.stringify(state),
    }),
  }
}

describe('#880 T-1 run progress', () => {
  it('counts completed parallel and included leaves, ignoring the include entry and stale state (AC1)', () => {
    const text = definition(`  prepare: { kind: implement }
  checks: { kind: generic, entry: true, when: { output: prepare.pr, is: [1] } }
  checks/review: { kind: review, group: checks, needs: [checks] }
  checks/fix: { kind: fix, group: checks, needs: [checks] }
  verify: { kind: review, needs: [prepare] }
  confirm: { kind: approval, needs: [prepare] }
`)
    const run = savedRun(text, {
      prepare: { state: 'ok' },
      checks: { state: 'ok' },
      'checks/review': { state: 'ok' },
      'checks/fix': { state: 'skipped' },
      verify: { state: 'failed' },
      confirm: { state: 'needs-decision' },
      removed: { state: 'ok' },
    })

    expect(progress(frozenWorkflow(run), requireState(run))).toEqual({
      done: 3,
      total: 5,
      loops: [],
    })
  })

  it('returns zero units for an empty workflow (AC1 boundary)', () => {
    const workflow: Workflow = {
      version: 1,
      name: 'progress',
      file: 'workflow.yaml',
      lines: {},
      steps: [],
    }
    const run = savedRun('', {})

    expect(progress(workflow, requireState(run))).toEqual({ done: 0, total: 0, loops: [] })
  })

  it('counts a running loop as one unfinished unit and reports its round (AC2)', () => {
    const run = savedRun(
      rounds('stop'),
      {
        prepare: { state: 'ok' },
        rounds: { state: 'running' },
        'rounds/review': { state: 'failed', round: 2 },
        'rounds/fix': { state: 'ok', round: 2 },
      },
      { rounds: { round: 2, max: 3 } },
    )

    expect(progress(frozenWorkflow(run), requireState(run))).toEqual({
      done: 1,
      total: 2,
      loops: [{ step: 'rounds', round: 2, max: 3 }],
    })
  })

  it.each([
    ['met its exit condition', 'stop', 'ok', { round: 2, max: 3 }],
    ['exhausted and continued', 'continue', 'exhausted', { round: 3, max: 3, exhausted: true }],
  ] as const)('counts one completed loop when it %s (AC2)', (_, onExhaustion, state, loop) => {
    const run = savedRun(
      rounds(onExhaustion),
      { prepare: { state: 'ok' }, rounds: { state } },
      { rounds: loop },
    )

    expect(progress(frozenWorkflow(run), requireState(run))).toMatchObject({ done: 2, total: 2 })
  })

  it('keeps progress unchanged when a parked loop receives more rounds (AC3)', async () => {
    const text = rounds('stop')
    const run = savedRun(
      text,
      { prepare: { state: 'ok' }, rounds: { state: 'exhausted', reason: 'loop-max', round: 3 } },
      { rounds: { round: 3, max: 3, exhausted: true } },
    )
    const workflow = frozenWorkflow(run)
    const parked = requireState(run)

    expect(
      await start(run, { text, file: 'progress.yaml' }, { card: '880', moreRounds: 2 }),
    ).toEqual({ status: 'resumed', warnings: [] })
    expect(progress(workflow, parked)).toMatchObject({ done: 1, total: 2 })
    expect(progress(workflow, requireState(run))).toEqual({
      done: 1,
      total: 2,
      loops: [{ step: 'rounds', round: 4, max: 5 }],
    })
  })

  it('deducts a completed leaf reopened by a return (AC1 business rule)', () => {
    const text = definition('  review: { kind: review }\n')
    const settled = savedRun(text, { review: { state: 'ok', executions: 1 } })
    const reopened = savedRun(text, { review: { state: 'pending', executions: 1 } })
    const workflow = frozenWorkflow(settled)

    expect(progress(workflow, requireState(settled)).done).toBe(1)
    expect(progress(workflow, requireState(reopened)).done).toBe(0)
  })
})
