import {
  runSteps,
  settleAgentStep,
  type StepEvent,
  type WorkflowHost,
  type AgentLaunchResult,
} from '.'
import { next, start, type StepLaunch, type RunStateFile } from '../engine'
import { createMemoryFiles } from '../engine/memory-files'
import { cardStateOf } from '../grammar'
import type { StepTelemetry } from '../telemetry'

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

it('#696/#704: settles a conversation from the final message even when its envelope contains other metadata', async () => {
  const files = createMemoryFiles()
  const run = { dir: DIR, files }
  await start(run, SOURCE, { card: '627' })
  const [step] = (await next(run)).ready
  const envelope = { final: IMPLEMENTED, result: { status: 'blocked' as const, summary: 'draft' } }
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    launch: async () => {
      throw new Error('unexpected launch')
    },
  }
  expect(await settleAgentStep(host, run, step!, envelope)).toMatchObject({ status: 'ok', pr: 12 })
})

const telemetryOf = (host: WorkflowHost) =>
  host.files
    .readFileSync(`${DIR}/telemetry.jsonl`)
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line))

describe('loop telemetry (#670 AC-6)', () => {
  it('records each inner execution with its round', async () => {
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
    let reviews = 0
    const failedReview = fenced({
      status: 'failed',
      summary: 'gap',
      verdict: 'changes-requested',
      reportPath: '.pair/working/reviews/report.md',
      reviewedHead: HEAD,
      findings: [{ id: 'f', severity: 'Major', title: 'gap', blocking: true, origin: 'new' }],
    })
    const fixed = fenced({
      status: 'ok',
      summary: 'fixed',
      head: HEAD,
      resolutions: [{ id: 'f', status: 'resolved', reason: 'fixed' }],
    })
    const { host } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => (++reviews === 1 ? failedReview : REVIEWED),
      'pair-process-fix': () => fixed,
    })
    await start({ files: host.files, dir: DIR }, { text, file: 'quick.yaml' }, { card: '627' })
    expect(
      (await runSteps(host, DIR, { host: 'pair-run', settings: () => ({ engine: 'claude' }) })).run,
    ).toBe('done')
    const records = telemetryOf(host)
    expect(
      records.filter(record => record.type === 'step').map(record => [record.step, record.round]),
    ).toEqual([
      ['implement', undefined],
      ['rounds/review', 1],
      ['rounds/fix', 1],
      ['rounds/review', 2],
    ])
  })
})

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

describe('#728 AC-17: escalation telemetry', () => {
  it('records exhaustion before ending a run skipped by assignment (#723 AC-4, #728 AC-13/14/17)', async () => {
    const text = `version: 1
name: quick
assign: none
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 1
    escalate: { exhausted: continue }
    steps:
      review: { kind: review }
      fix: { kind: implement, when: { output: implement.status, is: [failed] } }
  fallback:
    kind: implement
    assign: me
    when: { output: rounds.status, is: [exhausted] }
`
    const { host, launched } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => fenced({ status: 'failed', summary: 'gap' }),
    })
    const assignCard: NonNullable<WorkflowHost['assignCard']> = async assign =>
      assign === 'me' ? 'held by alice' : undefined
    await start({ files: host.files, dir: DIR }, { ...SOURCE, text }, { card: '627' })

    const outcome = await runSteps({ ...host, assignCard }, DIR, {
      host: 'pair-run',
      settings: () => ({ engine: 'claude' }),
    })

    expect(outcome).toMatchObject({
      run: 'skipped',
      last: { step: 'fallback', reason: 'card-held', summary: 'held by alice' },
    })
    expect(launched.map(one => one.step)).toEqual(['implement', 'rounds/review'])
    expect(statesOf(host)).toMatchObject({ rounds: 'exhausted', fallback: 'pending' })
    const records = telemetryOf(host)
    expect(records.filter(record => record.type === 'step').map(record => record.step)).toEqual([
      'implement',
      'rounds/review',
      'rounds',
    ])
    expect(records.at(-2)).toMatchObject({
      status: 'exhausted',
      escalate: { status: 'exhausted', do: 'continue' },
    })
    expect(records.at(-1)).toMatchObject({ type: 'run', status: 'skipped' })
  })

  it.each([
    ['failed', 'escalate: { failed: continue }', 'done', 'continue'],
    [
      'needs-decision',
      'escalate: { needs-decision: { do: stop, comment: Pick } }',
      'parked',
      'stop',
    ],
    ['blocked', '', 'parked', undefined],
    ['failed', 'on-failed: continue', 'done', undefined],
    ['ok', 'escalate: { failed: stop }', 'done', undefined],
  ])(
    'records %s with policy %s only when its explicit rule fires',
    async (status, rule, end, action) => {
      const { host } = fakeHost({
        'pair-process-implement': () => IMPLEMENTED,
        'pair-process-review': () =>
          status === 'ok' ? REVIEWED : fenced({ status, summary: 'waiting', reason: 'condition' }),
      })
      const text = `${QUICK}${rule === '' ? '' : `    ${rule}\n`}  later: { kind: implement }\n`
      await start({ files: host.files, dir: DIR }, { ...SOURCE, text }, { card: '627' })

      const outcome = await runSteps(host, DIR, {
        host: 'pair-run',
        settings: () => ({ engine: 'claude' }),
      })

      expect(outcome.run).toBe(end)
      const row = telemetryOf(host).find(
        record => record.type === 'step' && record.step === 'review',
      )
      expect(row).toMatchObject({ schema: 2, status })
      if (action === undefined) expect(row).not.toHaveProperty('escalate')
      else expect(row?.escalate).toEqual({ status, do: action })
    },
  )

  it.each([
    ['escalate: { exhausted: continue }', '', 'done', 'continue', 3],
    [
      'escalate: { exhausted: stop }',
      ', when: { output: implement.status, is: [failed] }',
      'parked',
      'stop',
      2,
    ],
    ['on-max: fail', '', 'failed', undefined, 3],
    ['on-max: escalate', '', 'parked', undefined, 3],
  ])('records exhausted with policy %s and child condition %s', async (...scenario) => {
    const [rule, when, end, action, steps] = scenario
    const text = `version: 1
name: quick
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 1
    ${rule}
    steps:
      review: { kind: review }
      fix: { kind: implement${when} }
`
    const { host, launched } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => fenced({ status: 'failed', summary: 'gap' }),
    })
    const metered: WorkflowHost = {
      ...host,
      launch: (step, message, meter) => {
        meter({ read: 7, cached: 3, written: 2 })
        return host.launch(step, message, meter)
      },
    }
    await start({ files: host.files, dir: DIR }, { ...SOURCE, text }, { card: '627' })

    let tick = 0
    const outcome = await runSteps(metered, DIR, {
      host: 'pair-run',
      settings: () => ({ engine: 'claude' }),
      now: () => new Date(10 * tick++),
    })

    expect(outcome.run).toBe(end)
    expect(statesOf(host)).toMatchObject({
      rounds: 'exhausted',
      'rounds/fix': when === '' ? 'ok' : 'skipped',
    })
    expect(launched).toHaveLength(steps)
    const records = telemetryOf(host)
    const rounds = records.filter(record => record.type === 'step' && record.step === 'rounds')
    expect(rounds).toMatchObject([
      {
        schema: 2,
        kind: 'loop',
        status: 'exhausted',
        round: 1,
        tokens: { read: { value: 0 }, cached: { value: 0 }, written: { value: 0 } },
      },
    ])
    if (action === undefined) expect(rounds[0]).not.toHaveProperty('escalate')
    else expect(rounds[0]?.escalate).toEqual({ status: 'exhausted', do: action })
    expect(records.at(-1)).toMatchObject({
      type: 'run',
      status: end,
      steps,
      durationMs: 10 * steps,
      tokens: {
        read: { value: 7 * steps, source: 'measured' },
        cached: { value: 3 * steps, source: 'measured' },
        written: { value: 2 * steps, source: 'measured' },
      },
    })
  })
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

describe('#728 AC-8: escalation comments', () => {
  const source = {
    ...SOURCE,
    text: `${QUICK}    escalate:
      needs-decision: { do: stop, comment: 'Decision: {reason}. Confirm: {reason}.' }
      blocked: { do: stop, comment: 'Blocked: {reason}.' }
  later: { kind: implement }
`,
  }
  const card = '627'
  const result = (status = 'needs-decision', reason?: string) =>
    fenced({ status, summary: 'waiting', ...(reason !== undefined && { reason }) })
  type Comment = { card: string; marker: string; body: string }

  it('uses one card comment for the same stop and new comments for a new status and restart', async () => {
    const answers = [
      result('needs-decision', 'pick A or B'),
      result('needs-decision', 'pick A or B'),
      result('blocked'),
      result('needs-decision', 'pick A or B'),
    ]
    const fake = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => answers.shift(),
    })
    const comments = new Map<string, Comment>()
    const host = {
      ...fake.host,
      commentOnCard: async (comment: Comment) => {
        expect(statesOf(host).review).toMatch(/^(needs-decision|blocked)$/)
        comments.set(comment.marker, comment)
      },
    }
    const run = { files: host.files, dir: DIR }
    const stop = async (restart = false) => {
      await start(run, source, { card, restart })
      expect((await runSteps(host, DIR)).run).toBe('parked')
    }

    await stop()
    await stop()
    const afterRetry = [...comments.values()]
    expect.soft(afterRetry).toEqual([
      {
        card,
        marker: expect.stringMatching(/\S/),
        body: 'Decision: pick A or B. Confirm: pick A or B.',
      },
    ])
    await stop()
    await stop(true)
    expect([...comments.values()].map(comment => comment.body)).toEqual([
      'Decision: pick A or B. Confirm: pick A or B.',
      'Blocked: no reason given.',
      'Decision: pick A or B. Confirm: pick A or B.',
    ])
    expect(fake.launched.map(step => step.step)).not.toContain('later')
  })

  it.each(['absent', 'unavailable'] as const)(
    'keeps the workflow parked and warns when the comment host is %s',
    async capability => {
      const fake = fakeHost({
        'pair-process-implement': () => IMPLEMENTED,
        'pair-process-review': () => result(),
      })
      const warn = vi.fn()
      const commentOnCard = vi.fn(async (_comment: Comment) => {
        throw new Error('permission denied')
      })
      const host = { ...fake.host, warn, ...(capability === 'unavailable' && { commentOnCard }) }

      await start({ files: host.files, dir: DIR }, source, { card })
      expect((await runSteps(host, DIR)).run).toBe('parked')
      expect(statesOf(host)).toMatchObject({ review: 'needs-decision', later: 'pending' })
      if (capability === 'unavailable') expect.soft(commentOnCard).toHaveBeenCalledOnce()
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/comment.*(?:not written|could not be written)/i),
      )
    },
  )

  it('posts again when another round exhausts the loop, including after a skipped final step', async () => {
    const text = `version: 1
name: quick
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 1
    escalate: { exhausted: { do: stop, comment: 'Review did not converge.' } }
    steps:
      review: { kind: review }
      fix: { kind: implement, when: { output: implement.status, is: [failed] } }
`
    const fake = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => result('failed'),
    })
    const comments = new Map<string, string>()
    const host = {
      ...fake.host,
      commentOnCard: async ({ marker, body }: Comment) => void comments.set(marker, body),
    }
    const run = { files: host.files, dir: DIR }
    const telemetry = { host: 'pair-run' as const, settings: () => ({ engine: 'claude' }) }
    const loop = { ...SOURCE, text }

    await start(run, loop, { card })
    expect((await runSteps(host, DIR, telemetry)).run).toBe('parked')
    expect((await start(run, loop, { card })).status).toBe('parked')
    expect.soft([...comments.values()]).toEqual(['Review did not converge.'])
    await start(run, loop, { card, moreRounds: 1 })
    expect((await runSteps(host, DIR, telemetry)).run).toBe('parked')
    expect([...comments.values()]).toEqual(['Review did not converge.', 'Review did not converge.'])
  })
})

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

describe('runSteps: delegated implementation activation (#723 F8)', () => {
  it.each([
    ['Review', 'Review', 'done', ['skill sets Review', 'implementation starts']],
    ['none', 'none', 'done', ['implementation starts']],
    ['Done', 'none', 'done', ['implementation starts', 'host sets Done']],
    ['Review', 'Review', 'skipped', []],
  ] as const)('hands off state %s as %s for a %s run', async (state, target, result, expected) => {
    const board: string[] = []
    const { host, launched } = fakeHost({
      'pair-process-implement': (_step, message) => {
        if (result === 'skipped')
          return fenced({ status: 'failed', reason: 'card-held', summary: 'Held by alice' })
        const startState = /^- board-state: (.+)$/m.exec(message)?.[1] ?? 'In Progress'
        if (startState !== 'none') board.push(`skill sets ${startState}`)
        board.push('implementation starts')
        return IMPLEMENTED
      },
    })
    const text = `version: 1\nname: quick\nsteps:\n  implement: { kind: implement, state: ${state} }\n`
    await start({ files: host.files, dir: DIR }, { text, file: 'quick.yaml' }, { card: '627' })

    const outcome = await runSteps(
      {
        ...host,
        transition: async event => {
          if (event.state === 'running') board.push('host sets start state')
          if (event.state === 'ok' && state === 'Done') board.push('host sets Done')
        },
      },
      DIR,
    )

    expect(outcome.run).toBe(result)
    expect(board).toEqual(expected)
    expect(launched[0]?.message).toContain(`- board-state: ${target}\n`)
  })

  it.each([
    ['', '', undefined],
    ['', ', with: { assignee: alice }', 'alice'],
    ['assign: none\n', '', 'none'],
    ['assign: none\n', ', assign: alice', 'alice'],
    ['assign: me\n', ', with: { assignee: alice }', undefined],
  ] as const)(
    '#723 F12: delegates assignment with workflow %j and step options %j',
    async (workflow, options, expected) => {
      const { host, launched } = fakeHost({ 'pair-process-implement': () => IMPLEMENTED })
      const text = `version: 1\nname: quick\n${workflow}steps:\n  implement: { kind: implement, state: Review${options} }\n`
      await start({ files: host.files, dir: DIR }, { text, file: 'quick.yaml' }, { card: '627' })

      expect((await runSteps({ ...host, transition: async () => {} }, DIR)).run).toBe('done')
      expect(/^- assignee: (.+)$/m.exec(launched[0]?.message ?? '')?.[1]).toBe(expected)
    },
  )

  it('#723 F12: warns before launch when clearing the assignee requires a host hook', async () => {
    const { host, events, launched } = fakeHost({
      'pair-process-implement': () => {
        expect(events[0]).toMatchObject({
          state: 'running',
          summary: expect.stringMatching(/Warning:.*unassign.*assignCard/),
        })
        return IMPLEMENTED
      },
    })
    const text = `version: 1\nname: quick\nassign: unassign\nsteps:\n  implement: { kind: implement }\n`
    await start({ files: host.files, dir: DIR }, { text, file: 'quick.yaml' }, { card: '627' })

    expect((await runSteps(host, DIR)).run).toBe('done')
    expect(launched[0]?.message).toContain('- assignee: none\n')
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

describe('runSteps: telemetry (US-697 AC-1, AC-2)', () => {
  it('appends one record per executed step, with the usage the host measured, then the closing record', async () => {
    const { host } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => REVIEWED,
    })
    const metered: WorkflowHost = {
      ...host,
      launch: (step, message, meter) => {
        meter({ read: 100, cached: 1000, written: 10 })
        return host.launch(step, message, meter)
      },
    }
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })
    // The clock is read at the start and at the end of each step.
    const clock = ['10:00:00', '10:01:30', '10:02:00', '10:02:30'].map(
      time => new Date(`2026-11-21T${time}.000Z`),
    )

    await runSteps(metered, DIR, {
      host: 'pair-run',
      settings: () => ({ engine: 'claude', model: 'claude-fable-5-2' }),
      now: () => clock.shift() as Date,
    })

    const tokens = {
      read: { value: 100, source: 'measured' },
      cached: { value: 1000, source: 'measured' },
      written: { value: 10, source: 'measured' },
    }
    const identity = { run: 'quick-627', workflow: 'quick', card: '627' }
    const launchedWith = { host: 'pair-run', engine: 'claude', model: 'claude-fable-5-2' }
    expect(
      host.files
        .readFileSync(`${DIR}/telemetry.jsonl`)
        .trimEnd()
        .split('\n')
        .map(line => JSON.parse(line) as unknown),
    ).toEqual([
      {
        type: 'step',
        schema: 2,
        ...identity,
        step: 'implement',
        kind: 'implement',
        uses: 'pair-process-implement',
        ...launchedWith,
        startedAt: '2026-11-21T10:00:00.000Z',
        durationMs: 90_000,
        tokens,
        status: 'ok',
        attempt: 1,
      },
      {
        type: 'step',
        schema: 2,
        ...identity,
        step: 'review',
        kind: 'review',
        uses: 'pair-process-review',
        findingCounts: { open: 0, blockingOpen: 0, resolved: 0, new: 0 },
        ...launchedWith,
        startedAt: '2026-11-21T10:02:00.000Z',
        durationMs: 30_000,
        tokens,
        status: 'ok',
        attempt: 1,
      },
      {
        type: 'run',
        schema: 2,
        ...identity,
        status: 'done',
        durationMs: 120_000,
        tokens: {
          read: { value: 200, source: 'measured' },
          cached: { value: 2000, source: 'measured' },
          written: { value: 20, source: 'measured' },
        },
        steps: 2,
      },
    ])
  })
})

describe('runSteps: a host that cannot measure usage (US-697 AC-4)', () => {
  it('estimates read from the message sent and written from the final message, as a lower bound', async () => {
    const answer = fenced({ status: 'failed', summary: 'gate red', reason: 'quality-gate' })
    const { host, launched } = fakeHost({ 'pair-process-implement': () => answer })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })

    await runSteps(host, DIR, { host: 'session', settings: () => ({ engine: 'claude' }) })

    const sent = launched[0]?.message.length as number
    const final = answer.length
    const [step] = host.files.readFileSync(`${DIR}/telemetry.jsonl`).split('\n')
    expect(JSON.parse(step as string)).toMatchObject({
      host: 'session',
      status: 'failed',
      reason: 'quality-gate',
      tokens: {
        read: { value: Math.ceil(sent / 4), source: 'estimated' },
        cached: { value: null, source: 'unknown' },
        written: { value: Math.ceil(final / 4), source: 'estimated' },
      },
      estimate: 'lower-bound-from-text',
    })
  })
})

describe('runSteps: the telemetry switch (US-697 AC-5)', () => {
  const SETTINGS = { host: 'pair-run', settings: () => ({ engine: 'claude' }) } as const

  it('writes no file and runs the same when telemetry is off', async () => {
    const { host, events } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => REVIEWED,
    })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })
    const off = await runSteps(host, DIR)
    expect(host.files.existsSync(`${DIR}/telemetry.jsonl`)).toBe(false)

    const on = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => REVIEWED,
    })
    await start({ files: on.host.files, dir: DIR }, SOURCE, { card: '627' })
    expect(await runSteps(on.host, DIR, SETTINGS)).toEqual(off)
    expect(on.events).toEqual(events)
    expect(on.host.files.readFileSync(`${DIR}/state.json`)).toBe(
      host.files.readFileSync(`${DIR}/state.json`),
    )
  })

  it.each([
    ['a host that listens', true],
    ['a host that does not', false],
  ])(
    'never fails a step on a write error, for %s: reported once, the run goes on',
    async (_name, listens) => {
      const { host } = fakeHost({
        'pair-process-implement': () => IMPLEMENTED,
        'pair-process-review': () => REVIEWED,
      })
      const files = host.files
      const broken: WorkflowHost = {
        ...host,
        files: {
          ...files,
          writeFile: (path, content) =>
            path.includes('telemetry.jsonl')
              ? Promise.reject(new Error('EACCES: permission denied'))
              : files.writeFile(path, content),
        },
      }
      await start({ files, dir: DIR }, SOURCE, { card: '627' })
      const warnings: string[] = []

      const outcome = await runSteps(broken, DIR, {
        ...SETTINGS,
        ...(listens && { warn: (message: string) => void warnings.push(message) }),
      })

      expect(outcome.run).toBe('done')
      expect(statesOf(host)).toEqual({ implement: 'ok', review: 'ok' })
      expect(warnings).toEqual(
        listens
          ? ['telemetry was not written: EACCES: permission denied — the run goes on without it']
          : [],
      )
    },
  )
})

describe('runSteps: settings per step (#672 AC-1)', () => {
  it('telemetry records the settings the configuration resolves for each step', async () => {
    const { host } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => REVIEWED,
    })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })
    await runSteps(host, DIR, {
      host: 'pair-run',
      settings: id => ({ engine: 'claude', model: id === 'review' ? 'opus' : 'sonnet' }),
    })
    const lines = host.files.readFileSync(`${DIR}/telemetry.jsonl`).trimEnd().split('\n')
    expect(lines.map(line => (JSON.parse(line) as { model?: string }).model)).toEqual([
      'sonnet',
      'opus',
      undefined,
    ])
  })
})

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

describe('index', () => {
  describe('classify', () => {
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

      it.each(['missing reader', 'unavailable facts'] as const)(
        'fails when %s',
        async unavailable => {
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
              return {
                final: '```json\n{"status":"ok","summary":"Classified","tier":"yellow"}\n```',
              }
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
        },
      )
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
    it.each(['risk', 'exposure'])(
      '#713 F5/F13 uses the reviewed tier for %s labels',
      async family => {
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
      },
    )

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
  })

  describe('host-kinds', () => {
    const TEXT = `version: 1
name: quick
steps:
  gate: { kind: gate, with: { gates: [quality-gate] } }
  approve:
    kind: approval
    when: { has: [risk:red] }
  after: { kind: gate, with: { gates: [quality-gate] } }
`
    const DIR = '/main/.pair/working/runs/quick-680'

    async function run(labels: string[], perform?: WorkflowHost['perform']) {
      const files = createMemoryFiles()
      await start({ files, dir: DIR }, { text: TEXT, file: 'quick.yaml' }, { card: '680' })
      const events: StepEvent[] = []
      const launched: StepLaunch[] = []
      const host: WorkflowHost = {
        files,
        style: { skill: name => name } as never,
        isSafeText: () => true,
        launch: async () => {
          throw new Error('no agent for a host kind')
        },
        card: async () => ({ labels }),
        ...(perform && { perform }),
        report: event => events.push(event),
      }
      const outcome = await runSteps(host, DIR)
      return { outcome, events, launched }
    }
    const ids = (events: StepEvent[]) => events.map(e => `${e.step}:${e.state}`)

    describe('host kinds (#680 AC-1, AC-3, AC-6)', () => {
      it('runs gate steps through perform, no agent, and reports a skipped step', async () => {
        const { outcome, events } = await run(['risk:green'], async () => ({
          status: 'ok',
          summary: 'passed',
        }))
        expect(outcome.run).toBe('done')
        expect(ids(events)).toEqual([
          'gate:running',
          'gate:ok',
          'approve:skipped',
          'after:running',
          'after:ok',
        ])
      })
      it('parks the run on an approval that returns needs-decision', async () => {
        const { outcome } = await run(['risk:red'], async step =>
          step.kind === 'approval'
            ? { status: 'needs-decision', reason: 'approval-pending', summary: 'waiting' }
            : { status: 'ok', summary: 'passed' },
        )
        expect(outcome.run).toBe('parked')
      })
      it('fails a host kind when the host has no executor', async () => {
        const { outcome, events } = await run(['risk:green'])
        expect(outcome.run).toBe('failed')
        expect(events.at(-1)).toMatchObject({ state: 'failed', reason: 'no-executor' })
      })
    })
  })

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

  describe('retries', () => {
    const result = (status: string, reason?: string): AgentLaunchResult => ({
      final: `\`\`\`json\n${JSON.stringify({ status, summary: status, reason })}\n\`\`\``,
    })
    const ok = result('ok')
    const crash: AgentLaunchResult = {
      fault: {
        kind: 'crash',
        detail: 'agent exited',
        exitCode: 1,
        signal: null,
        elapsedMs: 83,
        stderrTail: ['before exit'],
      },
    }
    const malformed = { final: 'no JSON' }

    function startTest(steps: string, answers: readonly (AgentLaunchResult | Error)[]) {
      const files = createMemoryFiles()
      const rename = files.rename
      const refused = new Map<string, { count: number; message: string }>()
      let interruptedRetry: string | undefined
      files.rename = async (from, to) => {
        const failure = refused.get(to)
        if (failure) {
          if (--failure.count === 0) refused.delete(to)
          throw new Error(failure.message)
        }
        await rename(from, to)
        if (to === statePath && interruptedRetry !== undefined) {
          const saved = state().steps[interruptedRetry]
          if (saved?.executions === 2 && saved.attempts?.[0]?.attempt === 1) {
            interruptedRetry = undefined
            throw new Error('retry reservation interrupted')
          }
        }
      }
      const run = { dir: '/run', files }
      const sent: { attempt: number; round?: number | undefined; message: string }[] = []
      const host: WorkflowHost = {
        files,
        style: 'instruction',
        isSafeText: () => true,
        launch: async ({ attempt, round }, message) => {
          const answer = answers[sent.length]
          sent.push({ attempt, round, message })
          if (!answer) throw new Error('unexpected launch')
          if (answer instanceof Error) throw answer
          return answer
        },
      }
      const text = `version: 1\nname: quick\nsteps:\n${steps}\n`
      const statePath = '/run/state.json'
      const state = () => JSON.parse(files.readFileSync(statePath)) as RunStateFile
      return {
        sent,
        state,
        refuseNextTelemetryWrites: (count: number) => {
          refused.set('/run/telemetry.jsonl', { count, message: 'write refused' })
        },
        interruptResultWrite: (id: string) => {
          refused.set(`/run/steps/${id}/result.json`, {
            count: 1,
            message: 'result write interrupted',
          })
        },
        interruptRetryReservation: (id: string) => {
          interruptedRetry = id
        },
        useLegacyState: () =>
          files.writeFile(
            statePath,
            JSON.stringify(state(), (key, value) =>
              key === 'remainingRetries' ? undefined : value,
            ),
          ),
        telemetry: () =>
          files
            .readFileSync('/run/telemetry.jsonl')
            .trim()
            .split('\n')
            .map(line => JSON.parse(line) as StepTelemetry),
        run: async (engine = 'fake') => {
          await start(run, { text, file: 'quick.yaml' }, { card: '704' })
          return runSteps(host, run.dir, { host: 'pair-run', settings: () => ({ engine }) })
        },
      }
    }

    const work = (options = '') => `  work: { kind: generic, skill: work${options} }`

    describe('#704: process retries', () => {
      it.each([1, 2])(
        '#704 F18: settles a persisted exhausted attempt from its original execution after %i refused writes',
        async count => {
          const test = startTest(work(', retries: 0'), [crash])
          test.interruptResultWrite('work')
          await expect(test.run('first-engine')).rejects.toThrow('result write interrupted')
          test.refuseNextTelemetryWrites(count)
          expect((await test.run('later-engine')).run).toBe('parked')
          expect(test.sent).toHaveLength(1)
          expect(test.telemetry()[0]).toMatchObject({
            engine: 'first-engine',
            durationMs: 83,
            tokens: { read: { value: null, source: 'unknown' } },
            diagnosis: { kind: 'crash' },
          })
        },
      )

      it.each([crash, malformed])(
        'relaunches with the identical message and next attempt (AC-2)',
        async fault => {
          const test = startTest(work(', retries: 1'), [fault, ok])
          expect((await test.run()).run).toBe('done')
          expect(test.sent.map(attempt => attempt.attempt)).toEqual([1, 2])
          expect(test.sent[1]?.message).toBe(test.sent[0]?.message)
        },
      )

      it.each([
        [crash, 'parked', 'blocked', 'fault'],
        [malformed, 'failed', 'failed', 'invalid-result'],
      ] as const)(
        'uses the last fault when retries are exhausted (AC-3)',
        async (last, run, state, reason) => {
          const test = startTest(work(', retries: 1'), [crash, last])
          expect(await test.run()).toMatchObject({ run, last: { state, reason } })
          expect(test.sent).toHaveLength(2)
        },
      )

      it.each([
        { path: 'work', steps: work(', retries: 0') },
        {
          path: 'loop/work/round-1',
          steps: `  loop:\n    kind: loop\n    until: work\n    max: 1\n    on-max: fail\n    steps:\n    ${work(', retries: 0')}`,
        },
      ])('#704 F2: finalizes the recorded fault at $path on resume (AC-2, AC-3)', async row => {
        const test = startTest(row.steps, [crash, ok])
        test.interruptResultWrite(row.path)
        await expect(test.run()).rejects.toThrow('result write interrupted')

        expect(await test.run()).toMatchObject({ run: 'parked', last: { reason: 'fault' } })
        expect(test.sent.map(attempt => attempt.attempt)).toEqual([1])
        expect(test.telemetry().filter(entry => entry.diagnosis !== undefined)).toHaveLength(1)
      })

      it.each([
        { id: 'work', round: undefined, steps: work(', retries: 1') },
        {
          id: 'loop/work',
          round: 1,
          steps: `  loop:\n    kind: loop\n    until: work\n    max: 1\n    on-max: fail\n    steps:\n    ${work(', retries: 1')}`,
        },
      ])('#704 F10: restores fault telemetry for $id after reservation (AC-4)', async row => {
        const test = startTest(row.steps, [crash, ok])
        test.interruptRetryReservation(row.id)
        await expect(test.run()).rejects.toThrow('retry reservation interrupted')
        const outcome = await test.run()
        expect(outcome).toMatchObject({
          run: 'done',
          faults: [{ step: row.id, attempts: [{ attempt: 1, kind: 'crash' }] }],
        })

        const entries = test.telemetry().filter(entry => entry.type === 'step')
        expect(entries).toEqual([
          expect.objectContaining({
            step: row.id,
            host: 'pair-run',
            engine: 'fake',
            attempt: 1,
            ...(row.round !== undefined && { round: row.round }),
            reason: 'fault',
            diagnosis: {
              kind: 'crash',
              detail: '[redacted]',
              exitCode: 1,
              signal: null,
              elapsedMs: 83,
              stderrTail: ['[redacted]'],
            },
          }),
          expect.objectContaining({ step: row.id, status: 'ok' }),
        ])

        await test.run()
        expect(test.telemetry().filter(entry => entry.diagnosis !== undefined)).toHaveLength(1)
      })

      it.each([
        { retries: 1, legacy: false },
        { retries: 2, legacy: false },
        { retries: 1, legacy: true },
      ])(
        '#704 F2: resumes with the unspent part of a budget of $retries (AC-2, legacy=$legacy)',
        async ({ retries, legacy }) => {
          const test = startTest(work(`, retries: ${retries}`), [
            crash,
            new Error('interrupted'),
            crash,
            ok,
          ])
          await expect(test.run()).rejects.toThrow('interrupted')
          expect(test.state().steps['work']).toMatchObject({ state: 'running', executions: 2 })
          if (legacy) await test.useLegacyState()

          expect(await test.run()).toMatchObject({ run: retries === 1 ? 'parked' : 'done' })
          expect(test.sent.map(attempt => attempt.attempt)).toEqual(
            retries === 1 ? [1, 2, 3] : [1, 2, 3, 4],
          )
          expect(new Set(test.sent.map(attempt => attempt.message)).size).toBe(1)
        },
      )

      it('#752 F7: reports return exhaustion after a process fault (AC6)', async () => {
        const steps = `  review: { kind: generic, skill: work }
  align:
    kind: generic
    skill: work
    retries: 1
    return: { step: review, max: 1, on-max: fail }`
        const test = startTest(steps, [ok, crash])
        const outcome = await test.run()
        expect(outcome).toMatchObject({ run: 'failed', last: { reason: 'return-max' } })
        expect(test.sent).toHaveLength(2)
        expect(outcome.faults).toMatchObject([{ step: 'align', attempts: [{ kind: 'crash' }] }])
      })

      it('#752 F7: reports exhausted alignment after a replay and prior fault', async () => {
        const steps = `  review: { kind: generic, skill: work }
  align:
    kind: generic
    skill: work
    retries: 1
    return: { step: review, max: 3, on-max: fail }`
        const test = startTest(steps, [ok, crash, ok, ok, crash])
        expect(await test.run()).toMatchObject({ run: 'failed', last: { reason: 'return-max' } })
        expect(test.sent).toHaveLength(5)
      })

      it('routes the exhausted fault through blocked escalation (AC-3)', async () => {
        const steps = `${work(', retries: 0, escalate: { blocked: continue }')}
  fallback: { kind: generic, skill: work, when: { output: work.status, is: [blocked] } }`
        const test = startTest(steps, [crash, ok])
        expect(await test.run()).toMatchObject({ run: 'done', last: { step: 'fallback' } })
      })

      it('keeps legacy fault handling when retries is absent (AC-2)', async () => {
        const test = startTest(work(), [crash])
        expect(await test.run()).toMatchObject({ run: 'failed', last: { reason: 'no-result' } })
        expect(test.sent).toHaveLength(1)
      })

      it.each(['failed', 'blocked', 'needs-decision'])(
        'never retries a returned %s (AC-2)',
        async status => {
          const agent = '  work: { kind: implement, retries: 2 }'
          const test = startTest(agent, [result(status, 'invalid-result')])
          expect(await test.run()).toMatchObject({ last: { state: status } })
          expect(test.sent).toHaveLength(1)
        },
      )

      it('retries a loop child within its one allowed round (AC-5)', async () => {
        const steps = `  loop:
    kind: loop
    until: work
    max: 1
    on-max: fail
    steps:
    ${work(', retries: 1')}`
        const test = startTest(steps, [crash, ok])
        expect((await test.run()).run).toBe('done')
        expect(test.sent.map(attempt => attempt.round)).toEqual([1, 1])
      })
    })

    it('#704 AC-4: records every fault even when a retry succeeds', async () => {
      const test = startTest(work(', retries: 2'), [crash, crash, ok])
      const outcome = await test.run()
      const diagnosis = {
        kind: 'crash',
        detail: 'agent exited',
        exitCode: 1,
        signal: null,
        elapsedMs: 83,
        stderrTail: ['before exit'],
      }
      const attempts = [1, 2].map(attempt => ({
        ...diagnosis,
        attempt,
        origin: { host: 'pair-run', engine: 'fake' },
      }))
      expect(test.state().steps['work']).toMatchObject({ state: 'ok', executions: 3, attempts })
      const safeDiagnosis = { ...diagnosis, detail: '[redacted]', stderrTail: ['[redacted]'] }
      expect(test.telemetry().filter(entry => entry.type === 'step')).toEqual([
        expect.objectContaining({ attempt: 1, reason: 'fault', diagnosis: safeDiagnosis }),
        expect.objectContaining({ attempt: 2, reason: 'fault', diagnosis: safeDiagnosis }),
        expect.objectContaining({ attempt: 3, status: 'ok' }),
      ])
      expect(outcome.faults).toEqual([{ step: 'work', attempts }])
    })
  })

  describe('step-gates', () => {
    const TEXT = (gates: string) => `version: 1
name: quick
steps:
  implement: { kind: implement${gates} }
`
    const DIR = '/main/.pair/working/runs/quick-729'
    const OK = `\`\`\`json
{ "status": "ok", "summary": "done", "branch": "feature/US-729-x", "pr": 1, "head": "${'a'.repeat(40)}" }
\`\`\``
    const FAILED = '```json\n{ "status": "failed", "summary": "no" }\n```'

    it.each([{ unattempted: ['T-1', 'T-2'] }, { unattempted: undefined }])(
      'records partial implementation without relaunching (%j)',
      async ({ unattempted }) => {
        const sent: string[] = []
        const final =
          '```json\n' +
          JSON.stringify({
            status: 'failed',
            summary: 'partial',
            reason: 'tasks-unattempted',
            unattempted,
          }) +
          '\n```'
        const { outcome } = await run('', final, undefined, sent)
        expect(sent).toHaveLength(1)
        expect(outcome).toMatchObject({ run: 'failed', last: { reason: 'tasks-unattempted' } })
      },
    )

    async function run(
      gates: string,
      final: string,
      runGates?: WorkflowHost['runGates'],
      sent: string[] = [],
    ) {
      const files = createMemoryFiles()
      await start({ files, dir: DIR }, { text: TEXT(gates), file: 'quick.yaml' }, { card: '729' })
      const events: StepEvent[] = []
      const host: WorkflowHost = {
        files,
        style: { skill: name => name } as never,
        isSafeText: () => true,
        launch: async (_step, message) => {
          sent.push(message)
          return { final }
        },
        ...(runGates && { runGates }),
        report: event => events.push(event),
      }
      const outcome = await runSteps(host, DIR)
      return { outcome, events }
    }

    describe('step gates: validation the host runs after an ok step (#729 AC-7)', () => {
      it('runs the entries after an ok step, and the step stays ok when they pass', async () => {
        const seen: (readonly string[])[] = []
        const { outcome } = await run(", gates: ['target:pr']", OK, async entries => {
          seen.push(entries)
          return undefined
        })
        expect(outcome.run).toBe('done')
        expect(seen).toEqual([['target:pr']])
      })
      it('fails the step with the gate result when an entry is red', async () => {
        const { outcome, events } = await run(", gates: ['command:x']", OK, async () => ({
          status: 'failed',
          reason: 'gate-failed: command:x',
          summary: 'gate command:x failed',
        }))
        expect(outcome.run).toBe('failed')
        expect(events.at(-1)).toMatchObject({ state: 'failed', reason: 'gate-failed: command:x' })
      })
      it('runs no gate when the step itself failed or declares none', async () => {
        let calls = 0
        const spy = async () => {
          calls += 1
          return undefined
        }
        await run(", gates: ['target:pr']", FAILED, spy)
        await run('', OK, spy)
        expect(calls).toBe(0)
      })
      it('fails loudly when the host cannot run gates', async () => {
        const { events } = await run(", gates: ['target:pr']", OK)
        expect(events.at(-1)).toMatchObject({ state: 'failed', reason: 'no-executor' })
      })
    })

    it('does not relaunch a skill when a declared post-step gate fails', async () => {
      const sent: string[] = []
      const { outcome } = await run(
        ", gates: ['command:x']",
        OK,
        async () => ({
          status: 'failed',
          reason: 'gate-failed: command:x',
          summary: 'red gate',
        }),
        sent,
      )
      expect(sent).toHaveLength(1)
      expect(outcome).toMatchObject({ run: 'failed', last: { reason: 'gate-failed: command:x' } })
    })
  })
})
