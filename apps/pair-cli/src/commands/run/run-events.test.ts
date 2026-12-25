import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { readIterationOutcome, toLines } from './stream-reader'
import { ENGINES, type EngineId } from './engines'
import { parseRunEvent, type RunEvent, progressRunEvents } from './run-events'

async function eventsOf(name: string, engine: EngineId) {
  const content = readFileSync(join(__dirname, '__fixtures__', name), 'utf-8')
  const chunks = (async function* () {
    for (let index = 0; index < content.length; index += 50) yield content.slice(index, index + 50)
  })()
  const events: RunEvent[] = []
  const result = await readIterationOutcome(toLines(chunks), ENGINES[engine], undefined, e =>
    events.push(e),
  )
  return { events, result }
}

const EXPECTED = [
  ['loop-start', undefined],
  ['iteration', undefined],
  ['card-start', 'ENG-12'],
  ['stage', 'ENG-12'],
  ['stage', 'ENG-12'],
  ['card-end', 'ENG-12'],
  ['loop-end', undefined],
]

describe('run events — one typed source per engine stream (US-573 AC1)', () => {
  it.each([
    ['claude-workflow-events.jsonl', 'claude'],
    ['codex-workflow-events.jsonl', 'codex'],
    ['pi-workflow-events.jsonl', 'pi'],
  ] as const)('%s maps to the expected event sequence, once each', async (fixture, engine) => {
    const { events } = await eventsOf(fixture, engine)
    expect(events.map(e => [e.event, e.card])).toEqual(EXPECTED)
    expect(events.find(e => e.event === 'stage' && e.stage === 'review')?.pr).toBe(41)
    expect(events.at(-1)?.status).toBe('completed')
  })

  it('keeps a non-numeric card id unchanged and coerces a numeric one to its string', () => {
    expect(parseRunEvent('{"event":"card-start","card":"ENG-12"}')?.card).toBe('ENG-12')
    expect(parseRunEvent('{"event":"card-start","card":573}')?.card).toBe('573')
  })

  it('refuses an unknown event, a non-object body and a card that is neither string nor number', () => {
    expect(parseRunEvent('{"event":"teleport"}')).toBeUndefined()
    expect(parseRunEvent('[1,2]')).toBeUndefined()
    expect(parseRunEvent('{"event":"stage","card":{"x":1}}')).toBeUndefined()
    expect(parseRunEvent('{not json')).toBeUndefined()
  })

  it('skips and COUNTS malformed event bodies and unparseable stream lines — never fatal', async () => {
    const { events, result } = await eventsOf('claude-malformed-events.jsonl', 'claude')
    expect(events.map(e => e.card)).toEqual(['9'])
    expect(result.outcome).toBe('success')
    expect(result.skippedLines).toBe(4)
  })

  it('an engine stream with no event at all reports zero run events (the degrade signal)', async () => {
    const { events, result } = await eventsOf('claude-success.jsonl', 'claude')
    expect(events).toEqual([])
    expect(result.runEvents ?? 0).toBe(0)
  })
})

describe('#880 AC6 run event progress', () => {
  const progress = { done: 1, total: 3, loops: [{ step: 'retry', round: 2, max: 3 }] }
  const stage = { event: 'stage', card: '42', stage: 'retry/check', worker: 'a' }

  it('keeps validated progress on the event alongside unrelated extra fields', () => {
    expect(parseRunEvent(JSON.stringify({ ...stage, progress }))).toEqual({
      event: 'stage',
      card: '42',
      stage: 'retry/check',
      progress,
      extra: { worker: 'a' },
    })
  })

  it.each([
    ['fractional done', { ...progress, done: 0.5 }],
    ['negative total', { ...progress, total: -1 }],
    ['non-array loops', { ...progress, loops: progress.loops[0] }],
    ['invalid loop entry', { ...progress, loops: [{ step: 'retry', round: 2, max: '3' }] }],
  ])('drops %s progress and retains the stage', (_name, invalid) => {
    expect(parseRunEvent(JSON.stringify({ ...stage, progress: invalid }))).toEqual({
      event: 'stage',
      card: '42',
      stage: 'retry/check',
      extra: { worker: 'a' },
    })
  })
})

describe('#917 AC6 run event eligibility', () => {
  const at = '2026-12-24T10:00:00.000Z'
  const stage = { event: 'stage', card: '42', stage: 'review' }
  const closed = { outcome: 'ineligible', at, fact: 'closed' }

  it.each([
    ['eligible', { outcome: 'eligible', at }],
    ['closed', { ...closed, suggested: 'parked', worktree: '/worktrees/42', continues: ['43'] }],
    ['reassigned', { outcome: 'ineligible', at, fact: 'assignee', from: ['alice'], to: [] }],
    ['unknown', { outcome: 'unknown', at, error: 'HTTP 502' }],
  ])('keeps the %s outcome on the stage', (_name, eligibility) => {
    expect(parseRunEvent(JSON.stringify({ ...stage, eligibility }))).toEqual({
      ...stage,
      eligibility,
    })
  })

  it.each([
    ['not an object', 'eligible'],
    ['an unlisted outcome', { outcome: 'stopped', at }],
    ['no time', { outcome: 'eligible' }],
    ['an unreadable time', { outcome: 'eligible', at: 'soon' }],
    ['ineligible without its fact', { outcome: 'ineligible', at }],
    ['an unlisted fact', { ...closed, fact: 'status' }],
    ['a reassignment without the assignees', { ...closed, fact: 'assignee' }],
    ['assignees that are not logins', { ...closed, fact: 'assignee', from: [1], to: [] }],
    ['unknown without its cause', { outcome: 'unknown', at }],
    ['an unlisted suggestion', { ...closed, suggested: 'stop' }],
    ['a worktree that is not a path', { ...closed, worktree: 7 }],
    ['continuing runs that are not ids', { ...closed, continues: '43' }],
  ])('drops an outcome with %s and retains the stage', (_name, eligibility) => {
    expect(parseRunEvent(JSON.stringify({ ...stage, eligibility }))).toEqual(stage)
  })
})

describe('run-events-claude-live', () => {
  const read = async (
    content: string,
    options?: { maxFixRounds?: number },
  ): Promise<RunEvent[]> => {
    const events: RunEvent[] = []
    await readIterationOutcome(
      toLines(
        (async function* () {
          yield content
        })(),
      ),
      ENGINES.claude,
      undefined,
      e => events.push(e),
      options,
    )
    return events
  }

  const fixture = () =>
    readFileSync(join(__dirname, '__fixtures__', 'claude-live-workflow-progress.jsonl'), 'utf-8')

  const withoutRepeats = (stages: string[]) => stages.filter((s, i) => s !== stages[i - 1])

  const stagesOf = (events: RunEvent[], card: string) =>
    withoutRepeats(events.filter(e => e.card === card && e.event === 'stage').map(e => e.stage!))

  const endsOf = (events: RunEvent[], card: string) =>
    events.filter(e => e.card === card && e.event === 'card-end').map(e => e.status)

  const DONE = ['merged', 'completed']

  const progressLine = (...labels: string[]) =>
    JSON.stringify({
      type: 'system',
      subtype: 'task_progress',
      workflow_progress: labels.map((label, i) => ({
        type: 'workflow_agent',
        index: i + 1,
        label,
        agentId: `a${i}`,
      })),
    })

  const resultLine = (result: string, error = false) =>
    JSON.stringify({
      type: 'result',
      subtype: error ? 'error_during_execution' : 'success',
      is_error: error,
      result,
    })

  const stream = (...lines: string[]) => `${lines.join('\n')}\n`

  // r0-3 (recorded live, claude 2.x, 2026-10-23): a background Workflow's log() never reaches
  // `claude -p` stream-json; its agents' labels do, live, in system/task_progress.workflow_progress.
  describe('claude live stream (recorded fixture, r0-3)', () => {
    it('r2-6-w2: with no run policy the max is unknown — stages are [implement, review, fix 1/?, merge]', async () => {
      const events = await read(fixture())
      expect(events.filter(e => e.card === '573')[0]?.event).toBe('card-start')
      expect(stagesOf(events, '573')).toEqual(['implement', 'review', 'fix 1/?', 'merge'])
    })

    it('r2-6-w3: the run policy maxFixRounds 10 reaches the claude path — fix 1/10', async () => {
      const events = await read(fixture(), { maxFixRounds: 10 })
      expect(stagesOf(events, '573')).toEqual(['implement', 'review', 'fix 1/10', 'merge'])
    })

    it('r2-7-w1: a card opened from progress is closed at iteration end with the explicit unknown status', async () => {
      const events = (await read(fixture())).filter(e => e.card === '573')
      expect(events.at(-1)?.event).toBe('card-end')
      expect(endsOf(events, '573')).toEqual(['unknown'])
    })

    it('r2-7-w2: a readable workflow result names the card status it returned', async () => {
      const returned = JSON.stringify({
        workflowVersion: '4.0.1',
        batch: [{ id: '573', status: 'ready-for-merge' }],
        note: '1/1 cards advanced (1 ready-for-merge)',
      })
      const events = await read(stream(progressLine('implement:#573'), resultLine(returned)))
      expect(endsOf(events, '573')).toEqual(['ready-for-merge'])
    })

    // pair-loop.js (the default `pair run` skill) returns { iterations, log: [{ iteration, id, status }] }.
    const loopReturn = JSON.stringify({
      iterations: 1,
      log: [{ iteration: 0, id: '573', status: 'ready-for-merge' }],
    })

    it('r2-7-w5: the pair-loop return log[].{id,status} names the card status', async () => {
      const events = await read(stream(progressLine('implement:#573'), resultLine(loopReturn)))
      expect(endsOf(events, '573')).toEqual(['ready-for-merge'])
    })

    it('r2-7-w6: a return JSON quoted inside prose reads like the bare JSON', async () => {
      const prose = `Il workflow è terminato senza errori e il risultato è \`${loopReturn}\`.`
      const events = await read(stream(progressLine('implement:#573'), resultLine(prose)))
      expect(endsOf(events, '573')).toEqual(['ready-for-merge'])
    })

    it('r2-7-w3: an error terminal closes the progress-opened card with a non-done status', async () => {
      const events = await read(stream(progressLine('implement:#573'), resultLine('boom', true)))
      const ends = endsOf(events, '573')
      expect(ends).toHaveLength(1)
      expect(DONE).not.toContain(ends[0])
    })

    it('r2-7-w4: a stream cut before any terminal event still closes the card, never as done', async () => {
      const events = await read(stream(progressLine('implement:#573')))
      const ends = endsOf(events, '573')
      expect(ends).toHaveLength(1)
      expect(DONE).not.toContain(ends[0])
    })

    it('r2-7-c1: a card the workflow already ended is not closed a second time', async () => {
      const end = 'PAIR_EVENT {"event":"card-end","card":"573","status":"merged"}'
      const events = await read(stream(progressLine('implement:#573'), resultLine(end)))
      expect(endsOf(events, '573')).toEqual(['merged'])
    })

    it('r2-7-i1: with two progress-opened cards, only the one the workflow did not end is closed', async () => {
      const end = 'PAIR_EVENT {"event":"card-end","card":"573","status":"merged"}'
      const events = await read(
        stream(progressLine('implement:#573', 'implement:#574'), resultLine(end)),
      )
      expect(endsOf(events, '573')).toEqual(['merged'])
      expect(endsOf(events, '574')).toEqual(['unknown'])
    })
  })
})

describe('run-events-progress-labels', () => {
  // r3-g1: the claude path's progress labels (pair-implement-batch.js dispatch labels) must map the
  // way the workflow's own stageLabel does on the PAIR_EVENT path.
  const progress = (...labels: string[]) => ({
    type: 'system',
    subtype: 'task_progress',
    workflow_progress: labels.map((label, i) => ({
      type: 'workflow_agent',
      index: i + 1,
      label,
      agentId: `a${i}`,
    })),
  })

  const eventsOf = (...labels: string[]): RunEvent[] =>
    progressRunEvents(progress(...labels), new Set())

  const stageOf = (label: string): string | undefined =>
    eventsOf(label).find(e => e.event === 'stage')?.stage

  const FIX_1 = /^fix 1\/(\d+|\?)$/

  const PREPARE_573: RunEvent[] = [
    { event: 'card-start', card: '573' },
    { event: 'stage', card: '573', stage: 'prepare' },
  ]

  describe('progressRunEvents label grammar (r3-g1)', () => {
    it('r2-5-w1: prepare:phase #<id> opens card 573 at stage prepare, never a card named "phase"', () => {
      expect(eventsOf('prepare:phase #573')).toEqual(PREPARE_573)
    })

    it('r2-5-i1: prepare:phase then implement:#573 reuse one card — [card-start, prepare, implement]', () => {
      expect(eventsOf('prepare:phase #573', 'implement:#573')).toEqual([
        ...PREPARE_573,
        { event: 'stage', card: '573', stage: 'implement' },
      ])
    })

    it.each([
      'prepare:#573 r1-g1',
      'validate:#573 r1-g1',
      'green:#573 r1-g1',
      'green:#573 r1-g1 attempt 2',
      'prepare:#573 r1-g2 repair',
      'prepare:#573 r1-g1-rev1 revision',
    ])('r2-6-w1: round-1 label %s is fix 1/<max>', label => {
      expect(stageOf(label)).toMatch(FIX_1)
    })

    it('r2-6-b1: round n is carried — r3 is fix 3/<max>', () => {
      expect(stageOf('validate:#573 r3-g2')).toMatch(/^fix 3\/(\d+|\?)$/)
    })

    it('r2-6-b2: an unround (a0) contract stage is implement, as stageLabel round 0', () => {
      expect(stageOf('prepare:#573 a0')).toBe('implement')
      expect(stageOf('validate:#573 a0-rev1')).toBe('implement')
    })

    it.each([
      ['implement:#573', 'implement'],
      ['implement:#573 attempt 2', 'implement'],
      ['verify:#573 r1', 'review'],
      ['verify:#573 r0 reviewer 2', 'review'],
      ['merge:#573', 'merge'],
    ])('r2-6-c1: %s stays %s', (label, stage) => {
      expect(stageOf(label)).toBe(stage)
    })

    it('r2-6-w4: a retry-suffixed round label maps like its unsuffixed form', () => {
      expect(stageOf('green:#573 r1-g1 retry')).toMatch(FIX_1)
    })

    it.each([
      ['implement:#573 retry', 'implement'],
      ['verify:#573 r1 retry', 'review'],
    ])('r2-6-c2: retry-suffixed %s stays %s', (label, stage) => {
      expect(stageOf(label)).toBe(stage)
    })

    it('r2-5-w2: prepare:phase #573 retry maps like prepare:phase #573', () => {
      expect(eventsOf('prepare:phase #573 retry')).toEqual(PREPARE_573)
    })

    it.each([
      'tier:#573',
      'decide:#573 implement',
      'pr-lookup:#573',
      'escalate:#573',
      'pr-state:#573',
      'cascade:#573',
      'merge-check:#573',
      'autonomy:resolve',
    ])('r2-5-c1: relay label %s opens nothing', label => {
      expect(eventsOf(label)).toEqual([])
    })
  })
})
