import { FLEET_V2_SNAPSHOT, type FleetEvent, type FleetTelemetryRow } from '../protocol'
import { isStepEvent, without, type RunProjection, type StepProjection } from './projection'

type Measurement = Extract<FleetTelemetryRow, { type: 'step' }>
type Attempt = Pick<
  StepProjection,
  'step' | 'state' | 'kind' | 'round' | 'summary' | 'reason' | 'fault'
> & {
  readonly attempt: number
  readonly measurement?: Measurement
}
type History = Map<string, Map<string, Attempt>>

function record(history: History, observation: Attempt) {
  const { step, round, attempt } = observation
  const attempts = history.get(step) ?? new Map<string, Attempt>()
  const key = JSON.stringify([round, attempt])
  attempts.set(key, { ...attempts.get(key), ...observation })
  history.set(step, attempts)
}

function observe(history: History, event: FleetEvent) {
  if (event.type === 'pair.fleet.v1.telemetry.row' && event.data.type === 'step') {
    const { step, round, attempt, kind, status } = event.data
    record(history, {
      step,
      ...(round !== undefined && { round }),
      attempt,
      kind,
      state: status,
      measurement: event.data,
    })
  } else if (isStepEvent(event) && event.data.kind !== 'loop') {
    record(history, { state: 'running', ...event.data })
  } else if (event.type === FLEET_V2_SNAPSHOT || event.type === 'pair.fleet.v1.run.snapshot') {
    for (const { executions, ...step } of event.data.steps) {
      if (executions && step.state !== 'pending') record(history, { ...step, attempt: executions })
    }
  }
}

type AttemptView = Omit<Attempt, 'measurement'> &
  Partial<
    Pick<
      Measurement,
      'startedAt' | 'durationMs' | 'tokens' | 'findingCounts' | 'engine' | 'model' | 'uses'
    >
  >

function attemptView({ measurement, ...outcome }: Attempt): AttemptView {
  if (!measurement) return outcome
  const { startedAt, durationMs, tokens, findingCounts, engine, model, uses, reason } = measurement
  return {
    ...(reason && { reason }),
    ...outcome,
    startedAt,
    durationMs,
    tokens,
    ...(findingCounts && { findingCounts }),
    engine,
    ...(model && { model }),
    uses,
  }
}

// Runner observation times can reflect a replay. Only ledger rows time an execution.
function metrics(history: History) {
  let first = Infinity
  let last = -Infinity
  let workMs = 0
  let complete = true
  let measuredTokens: number | null = null
  for (const attempts of history.values()) {
    for (const { measurement } of attempts.values()) {
      if (!measurement) {
        complete = false
        continue
      }
      const start = Date.parse(measurement.startedAt)
      first = Math.min(first, start)
      last = Math.max(last, start + measurement.durationMs)
      workMs += measurement.durationMs
      for (const { source, value } of Object.values(measurement.tokens)) {
        if (source === 'measured') measuredTokens = (measuredTokens ?? 0) + value
      }
    }
  }
  return complete && first !== Infinity
    ? { elapsedMs: last - first, workMs, measuredTokens }
    : { elapsedMs: null, workMs: null, measuredTokens }
}

interface RunDetail {
  readonly steps: readonly (StepProjection & {
    readonly attempts: readonly AttemptView[]
  })[]
  readonly workflowProgress: NonNullable<RunProjection['progress']> | null
  readonly elapsedMs: number | null
  readonly workMs: number | null
  readonly measuredTokens: number | null
}

/** Events are in runner sequence order for the selected instance, across runner boots. */
export function runDetail(run: RunProjection, events: readonly FleetEvent[]): RunDetail {
  const history: History = new Map()
  for (const event of events) observe(history, event)
  // Snapshots list loop containers separately and omit step kinds.
  const loops = new Set(run.loops?.map(loop => loop.step))
  const steps = Object.values(run.steps).map(step => {
    if (step.kind === 'loop' || (!step.kind && loops.has(step.step))) {
      history.delete(step.step)
      return { ...step, attempts: [] }
    }
    const { attempt } = step
    if (attempt && step.state !== 'pending') {
      record(history, {
        ...without(step, 'startedAt', 'endedAt', 'seq', 'observedAt', 'source'),
        attempt,
      })
    }
    const attempts = Array.from(history.get(step.step)?.values() ?? [])
      .sort((a, b) => (a.round ?? 0) - (b.round ?? 0) || a.attempt - b.attempt)
      .map(attemptView)
    return { ...step, attempts }
  })
  return { steps, workflowProgress: run.progress ?? null, ...metrics(history) }
}
