import { describe, expect, it } from 'vitest'
import { FLEET_EXAMPLES } from '../protocol'
import type { FleetEvent } from '../protocol/types'
import { progressOf, project } from './projection'

type Name = keyof typeof FLEET_EXAMPLES extends `pair.fleet.v1.${infer N}` ? N : never
const SOURCE = 'pair-runner/rnr_example'

const ev = (name: Name, seq: number, over: Record<string, unknown> = {}) =>
  ({ ...FLEET_EXAMPLES[`pair.fleet.v1.${name}`], pairseq: seq, ...over }) as unknown as FleetEvent
const data = (name: Name, over: Record<string, unknown>) => ({
  data: { ...FLEET_EXAMPLES[`pair.fleet.v1.${name}`].data, ...over },
})
const TIME = '2026-12-22T15:04:05.120Z'
const stepEnded = (step: string, state: string, seq: number, over = {}) =>
  ev('step.ended', seq, { ...data('step.ended', { step, state }), ...over })
const apply = (...events: FleetEvent[]) =>
  events.reduce<ReturnType<typeof project>>((run, e) => project(run, e), undefined)!

// #882 AC3: monotone run/step projection (ADR-046 Projection)
describe('project', () => {
  it('run.started → step.started → step.ended → run.ended', () => {
    const started = apply(ev('run.started', 5))
    expect(started).toMatchObject({
      runnerId: 'rnr_example',
      repo: 'foomakers/pair',
      runId: 'implement-878',
      instanceId: 'inst_example',
      seq: 5,
      state: 'running',
      workflow: { name: 'implement' },
      card: '878',
      observedAt: TIME,
      source: SOURCE,
    })
    const running = project(started, ev('step.started', 7))!
    expect(running.steps['review']).toMatchObject({
      step: 'review',
      seq: 7,
      state: 'running',
      attempt: 2,
      round: 1,
      observedAt: TIME,
      source: SOURCE,
    })
    const ended = project(running, ev('step.ended', 8, { time: '2026-12-22T15:05:00.000Z' }))!
    expect(ended.steps['review']).toMatchObject({
      seq: 8,
      state: 'needs-decision',
      summary: 'Review complete.',
      observedAt: '2026-12-22T15:05:00.000Z',
    })
    expect(ended.seq).toBe(5) // step events never move the run-level seq
    expect(project(ended, ev('run.ended', 9))).toMatchObject({
      seq: 9,
      state: 'parked',
      reason: 'One decision is pending.',
    })
  })

  it.each([
    ['older run event', [ev('run.ended', 6), ev('run.started', 5)]],
    ['equal run seq', [ev('run.ended', 6), ev('run.started', 6)]],
    ['older step event', [stepEnded('review', 'ok', 8), ev('step.started', 7)]],
    ['equal step seq', [stepEnded('review', 'ok', 8), ev('step.started', 8)]],
  ])('%s changes nothing', (_n, [first, late]) => {
    const current = apply(ev('run.started', 1), first!)
    expect(project(current, late!)).toEqual(current)
  })

  it('an older event of an unseen step fills that step only', () => {
    const current = apply(ev('run.started', 1), ev('run.ended', 10), stepEnded('lint', 'ok', 9))
    const next = project(current, ev('step.started', 7, data('step.started', { step: 'build' })))!
    expect(next.steps['build']).toMatchObject({ seq: 7, state: 'running' })
    expect({ ...next, steps: undefined }).toEqual({ ...current, steps: undefined })
    expect(next.steps['lint']).toEqual(current.steps['lint'])
  })

  it('run.started after a later step.started still fills the workflow name', () => {
    const next = project(project(undefined, ev('step.started', 7)), ev('run.started', 5))!
    expect(next.workflow?.name).toBe('implement')
    expect(next.steps['review']).toMatchObject({ seq: 7, state: 'running' })
  })

  it('run.snapshot replaces all steps; older step events do not come back', () => {
    const current = apply(
      ev('run.started', 1),
      stepEnded('review', 'ok', 8),
      stepEnded('build', 'ok', 9),
    )
    const snap = project(current, ev('run.snapshot', 20))!
    expect(Object.keys(snap.steps)).toEqual(['review'])
    expect(snap.steps['review']).toMatchObject({ state: 'running', round: 1 })
    expect(snap).toMatchObject({ seq: 20, state: 'running', workflow: { name: 'implement' } })
    const later = project(project(snap, stepEnded('review', 'ok', 8)), stepEnded('build', 'ok', 9))
    expect(later).toEqual(snap)
  })

  // PR #911 R1-01
  it('a late run.snapshot keeps the steps updated by newer events', () => {
    const current = apply(
      ev('run.started', 1),
      stepEnded('review', 'ok', 3),
      ev('step.started', 4, data('step.started', { step: 'merge' })),
    )
    const snap = project(current, ev('run.snapshot', 2))!
    expect(snap.seq).toBe(2)
    expect(snap.steps).toEqual(current.steps)
  })

  it('a new pairinstance starts again; a late event of the old one is ignored', () => {
    const old = apply(ev('run.started', 5), ev('step.started', 7))
    const fresh = project(old, ev('run.started', 10, { pairinstance: 'inst_new' }))!
    expect(fresh).toMatchObject({ instanceId: 'inst_new', seq: 10, state: 'running', steps: {} })
    expect(project(fresh, ev('step.ended', 9))).toEqual(fresh)
  })

  it.each(['telemetry.row', 'log.chunk'] as const)('%s changes nothing', name => {
    const current = apply(ev('run.started', 1))
    expect(project(current, ev(name, 50))).toBe(current)
  })
})

describe('progressOf', () => {
  it('done counts ok and skipped steps out of all steps', () => {
    const run = apply(
      ev('run.started', 1),
      stepEnded('a', 'ok', 2),
      stepEnded('b', 'skipped', 3),
      stepEnded('c', 'failed', 4),
      ev('step.started', 5, data('step.started', { step: 'd' })),
    )
    expect(progressOf(run)).toEqual({ done: 2, total: 4 })
  })
})
