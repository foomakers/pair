import {
  createMemoryFiles,
  frozenWorkflow,
  hashOf,
  next,
  openFanoutRun,
  progress,
  record,
  requireState,
  start,
  type RunProgress,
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

function savedRun(
  text: string,
  steps: RunStateFile['steps'],
  loops?: RunStateFile['loops'],
  dir = DIR,
) {
  const state: RunStateFile = {
    schemaVersion: 1,
    workflow: { name: 'progress', hash: hashOf(text) },
    card: '880',
    steps,
    loops,
  }
  return {
    dir,
    files: createMemoryFiles({
      [`${dir}/workflow.yaml`]: text,
      [`${dir}/state.json`]: JSON.stringify(state),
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

  it('counts a loop skipped by its include without reporting a round (#880 AC1, PR904-02)', async () => {
    const text = definition(`  prepare: { kind: implement }
  checks: { kind: generic, entry: true, when: { output: prepare.pr, is: [2] } }
  checks/rounds:
    kind: loop
    group: checks
    needs: [checks]
    until: review
    max: 3
    steps:
      review: { kind: review }
`)
    const run = { files: createMemoryFiles(), dir: DIR }
    await start(run, { text, file: 'progress.yaml' }, { card: '880' })
    await next(run)
    await record(run, 'prepare', {
      status: 'ok',
      summary: 'PR opened',
      branch: 'feature/progress',
      pr: 1,
      head: 'a'.repeat(40),
    })

    expect(await next(run)).toMatchObject({ run: 'done' })
    expect(progress(frozenWorkflow(run), requireState(run))).toEqual({
      done: 2,
      total: 2,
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

const FANOUT_DIR = '/main/.pair/working/runs/discovery-880-replay'
const fanout = definition(`  discover: { kind: brainstorm }
  refine/story: { kind: generic, skill: my-skill, each: cards, each-group: refine }
  refine/tasks: { kind: generic, skill: my-skill }
  publish: { kind: generic, skill: my-skill }
`)

function fanoutParent(cards: readonly string[], group: RunStateFile['steps'] = {}) {
  return savedRun(
    fanout,
    {
      discover: { state: 'ok', outputs: { cards } },
      'refine/story': { state: 'pending' },
      'refine/tasks': { state: 'pending' },
      publish: { state: 'pending' },
      ...group,
    },
    undefined,
    FANOUT_DIR,
  )
}

function fanoutChild(
  parent: RunStateFile,
  card: string,
  tasks: RunStateFile['steps'][string],
): RunStateFile {
  return {
    ...parent,
    card,
    fanoutChild: 'refine/story',
    steps: {
      discover: { state: 'ok' },
      'refine/story': { state: 'ok' },
      'refine/tasks': tasks,
      publish: { state: 'skipped' },
    },
  }
}

const progressWithChildren: (
  workflow: Workflow,
  state: RunStateFile,
  children: readonly RunStateFile[],
) => RunProgress = progress

describe('#880 T-2 fan-out progress', () => {
  const cards = ['21', '22', '23']
  const settledGroup = {
    'refine/story': { state: 'ok' },
    'refine/tasks': { state: 'skipped', summary: 'executed in child runs' },
  } as const

  it('counts selected cards before any child exists (AC4, 0/3)', () => {
    const run = fanoutParent(cards)

    expect(progress(frozenWorkflow(run), requireState(run))).toEqual({
      done: 1,
      total: 5,
      loops: [],
    })
  })

  it('counts only the completed child for a legacy parent and children (AC4, 1/3)', () => {
    const run = fanoutParent(cards, { 'refine/story': { state: 'running' } })
    const state = requireState(run)
    const children = [
      fanoutChild(state, '21', { state: 'ok' }),
      fanoutChild(state, '22', { state: 'failed' }),
      fanoutChild(state, '23', { state: 'needs-decision' }),
    ]

    expect(progressWithChildren(frozenWorkflow(run), state, children)).toMatchObject({
      done: 2,
      total: 5,
    })
  })

  it.each([
    ['all child states are available', ['21', '22', '23'], 4],
    ['one child state is unreadable', ['21', '22'], 3],
  ] as const)(
    'uses child completion after the parent settles when %s (AC4)',
    (_, available, done) => {
      const run = fanoutParent(cards, settledGroup)
      const state = requireState(run)
      const children = available.map(card => fanoutChild(state, card, { state: 'ok' }))

      expect(progressWithChildren(frozenWorkflow(run), state, children)).toMatchObject({
        done,
        total: 5,
      })
    },
  )

  it('contributes no units after an empty fan-out is skipped (AC4 boundary)', () => {
    const run = fanoutParent([], {
      'refine/story': { state: 'skipped', summary: 'no cards produced' },
      'refine/tasks': { state: 'skipped', summary: 'no cards produced' },
    })

    expect(progress(frozenWorkflow(run), requireState(run))).toMatchObject({ done: 1, total: 2 })
  })

  it('counts only the child’s own group and ignores out-of-group skips (T-2)', () => {
    const run = fanoutParent(cards)
    const child = fanoutChild(requireState(run), '21', { state: 'pending' })

    expect(progress(frozenWorkflow(run), child)).toMatchObject({ done: 1, total: 2 })
  })

  it('writes the parent run ID to the new child state file (AC5)', async () => {
    const parent = fanoutParent(cards)
    const [launch] = (await next(parent)).ready
    if (launch === undefined) throw new Error('Expected the fan-out step to be ready')

    const child = await openFanoutRun(parent, launch, '21')

    expect(requireState(child)).toMatchObject({ card: '21', fanoutChild: 'refine/story' })
    expect(JSON.parse(child.files.readFileSync(`${child.dir}/state.json`))).toHaveProperty(
      'parentRun',
      'discovery-880-replay',
    )
  })
})
