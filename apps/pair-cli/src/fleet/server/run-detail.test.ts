import { expect, it } from 'vitest'
import { FLEET_EXAMPLES, type FleetEvent } from '../protocol'
import { project } from './projection'
import { runDetail } from './run-detail'

const snapshot = FLEET_EXAMPLES['pair.fleet.v1.run.snapshot']
const row = FLEET_EXAMPLES['pair.fleet.v1.telemetry.row']

// #888 AC5: count each parallel execution once, including revised telemetry.
it('#888 distinguishes elapsed span from cumulative work and preserves token sources', () => {
  const run = project(undefined, {
    ...snapshot,
    data: {
      ...snapshot.data,
      steps: [
        { step: 'left', state: 'ok' },
        { step: 'right', state: 'ok' },
      ],
    },
  })!
  const execution = (
    step: string,
    durationMs: number,
    pairseq: number,
  ): FleetEvent<'pair.fleet.v1.telemetry.row'> => ({
    ...row,
    pairseq,
    data: {
      ...row.data,
      step,
      attempt: 1,
      status: 'ok',
      durationMs,
      tokens:
        step === 'right'
          ? { ...row.data.tokens, cached: { source: 'measured', value: 80 } }
          : { ...row.data.tokens, written: { source: 'estimated', value: 10 } },
    },
  })
  const detail = runDetail(run, [
    execution('left', 5000, 5),
    execution('right', 1500, 6),
    execution('left', 2000, 7),
  ])
  expect(detail).toMatchObject({
    elapsedMs: 2000,
    workMs: 3500,
    measuredTokens: 2720,
    steps: [
      {
        step: 'left',
        attempts: [
          {
            attempt: 1,
            durationMs: 2000,
            tokens: {
              read: { source: 'measured', value: 1200 },
              cached: { source: 'unknown', value: null },
              written: { source: 'estimated', value: 10 },
            },
          },
        ],
      },
      { step: 'right' },
    ],
  })
})

// #888 AC3: snapshot observations aren't execution times or workflow progress.
it('#888 leaves missing metrics unavailable even when a step was observed', () => {
  const run = project(undefined, snapshot)!
  expect(runDetail(run, [snapshot])).toMatchObject({
    elapsedMs: null,
    workMs: null,
    measuredTokens: null,
    workflowProgress: null,
  })
})

// #888 AC3, AC5: no measured components differs from an explicit measured zero.
it.each([
  { read: { source: 'estimated', value: 12 }, expected: null },
  { read: { source: 'measured', value: 0 }, expected: 0 },
] as const)(
  '#888 reports $expected measured tokens for $read.source input',
  ({ read, expected }) => {
    const tokens = {
      ...row.data.tokens,
      read,
      written: { source: 'unknown', value: null },
    } as const
    const detail = runDetail(project(undefined, snapshot)!, [
      { ...row, data: { ...row.data, tokens } },
    ])
    expect(detail).toMatchObject({ measuredTokens: expected })
  },
)

const started = FLEET_EXAMPLES['pair.fleet.v1.step.started']
const ended = FLEET_EXAMPLES['pair.fleet.v1.step.ended']

// #888 AC1, AC3, AC5 (F-888-01): loop transitions describe a container, not work.
it('#888 times measured rounds without inventing loop attempts', () => {
  const loop = { step: 'cycle', kind: 'loop', attempt: 1 }
  const start = { ...started, data: { ...loop, round: 1 } }
  const end = { ...ended, pairseq: 13, data: { ...loop, round: 2, state: 'ok' } } as const
  const run = project(project(undefined, start), end)!
  const rounds = [1, 2].map(round => ({
    ...row,
    pairseq: 10 + round,
    data: {
      ...row.data,
      step: 'cycle/review',
      round,
      startedAt: round === 1 ? '2026-12-22T15:04:05.000Z' : '2026-12-22T15:04:06.250Z',
    },
  }))
  const events = [start, ...rounds, end]
  const detail = runDetail(run, events)
  expect(detail).toMatchObject({ elapsedMs: 2500, workMs: 2500 })
  expect(detail.steps[0]).toMatchObject({ step: 'cycle', state: 'ok', attempts: [] })
  expect(runDetail(project(run, { ...started, pairseq: 14 })!, events)).toMatchObject({
    elapsedMs: null,
    workMs: null,
  })
})

// #888 AC1 (F-888-01): snapshots identify containers through loops, without kind.
it('#888 keeps snapshot loop status without executions', () => {
  const event: FleetEvent<'pair.fleet.v1.run.snapshot'> = {
    ...snapshot,
    data: {
      ...snapshot.data,
      loops: [{ step: 'cycle', round: 2, max: 3 }],
      steps: [{ step: 'cycle', state: 'running', executions: 1 }],
    },
  }
  expect(runDetail(project(undefined, event)!, [event]).steps).toMatchObject([
    { step: 'cycle', state: 'running', attempts: [] },
  ])
})

const failedRound = {
  ...row,
  data: {
    ...row.data,
    step: 'cycle/review',
    status: 'failed',
    findingCounts: { open: 2, new: 2, resolved: 0 },
  },
} as const

// #888 AC1, AC2 (F-888-02): a whole round can finish between watcher scans.
it('#888 includes a child and its findings when only telemetry saw it', () => {
  const run = project(undefined, FLEET_EXAMPLES['pair.fleet.v1.run.started'])!
  expect(runDetail(run, [failedRound])).toMatchObject({
    measuredTokens: 1440,
    steps: [
      {
        step: 'cycle/review',
        state: 'failed',
        observedAt: row.time,
        source: row.source,
        attempts: [{ round: 1, attempt: 2, state: 'failed', findingCounts: { open: 2 } }],
      },
    ],
  })
})

// #888 AC1, AC2 (F-888-03): the watcher missed the end before the round reset.
it('#888 keeps a measured failure over the projected start of that round', () => {
  const start = { ...started, data: { ...started.data, step: failedRound.data.step } }
  const run = project(undefined, start)!
  expect(runDetail(run, [start, failedRound]).steps).toMatchObject([
    {
      state: 'failed',
      attempts: [{ state: 'failed', durationMs: 1250, findingCounts: { open: 2 } }],
    },
  ])
  const next = { ...start, pairseq: 12, data: { ...start.data, round: 2 } }
  const replay = { ...failedRound, pairseq: 13 }
  expect(runDetail(project(run, next)!, [start, failedRound, next, replay]).steps).toMatchObject([
    { state: 'running', round: 2, attempts: [{ state: 'failed' }, { state: 'running' }] },
  ])
})

// #888 AC2 (F-888-03): order revisions and explicit outcomes by runner sequence.
it('#888 accepts a revised outcome until a later transition supersedes it', () => {
  const revision = { ...row, data: { ...row.data, status: 'failed' } } as const
  const run = project(undefined, ended)!
  expect(runDetail(run, [ended, revision]).steps).toMatchObject([
    { state: 'failed', attempts: [{ state: 'failed', summary: 'Review complete.' }] },
  ])
  const later = { ...ended, pairseq: 12 }
  expect(runDetail(project(run, later)!, [ended, revision, later]).steps).toMatchObject([
    { state: 'needs-decision', attempts: [{ state: 'needs-decision', durationMs: 1250 }] },
  ])
})

const fault = FLEET_EXAMPLES['pair.fleet.v1.step.fault']

// #888 AC2, AC3 (F-888-04): diagnosis elapsedMs is not execution telemetry.
it('#888 shows a timeout without timing after a successful retry', () => {
  const retry = { ...ended, pairseq: 11, data: { ...ended.data, attempt: 3, state: 'ok' } } as const
  const run = project(project(project(undefined, started), fault), retry)!
  const detail = runDetail(run, [started, fault, retry])
  expect(detail).toMatchObject({
    elapsedMs: null,
    workMs: null,
    steps: [
      {
        state: 'ok',
        attempts: [
          { attempt: 2, state: 'failed', reason: expect.stringContaining('timeout') },
          { attempt: 3, state: 'ok' },
        ],
      },
    ],
  })
  expect(detail.steps[0]!.attempts[0]).not.toHaveProperty('durationMs')
})

// #888 AC2 (F-888-04): an explicit outcome supersedes the fault fallback.
it('#888 replaces a timeout with a later outcome for the same attempt', () => {
  const run = project(undefined, fault)!
  expect(runDetail(run, [fault]).steps[0]?.state).toBe('failed')
  const outcome = { ...ended, pairseq: 11, data: { ...ended.data, state: 'ok' } } as const
  const detail = runDetail(project(run, outcome)!, [fault, outcome])
  expect(detail.steps).toMatchObject([{ state: 'ok', attempts: [{ state: 'ok' }] }])
  expect(detail.steps[0]!.attempts[0]).not.toHaveProperty('reason')
})
