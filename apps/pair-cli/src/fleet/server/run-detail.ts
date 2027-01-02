import { FLEET_V2_SNAPSHOT, type FleetEvent, type FleetTelemetryRow } from '../protocol'
import { isStepEvent, without, type RunProjection, type StepProjection } from './projection'

type Measurement = Extract<FleetTelemetryRow, { type: 'step' }>
type Attempt = StepProjection & {
  readonly attempt: number
  readonly measurement?: Measurement
}
type History = Map<string, Map<string, Attempt>>

function record(history: History, observation: Attempt) {
  if (observation.kind === 'loop') return
  const { step, round, attempt } = observation
  const attempts = history.get(step) ?? new Map<string, Attempt>()
  const key = JSON.stringify([round, attempt])
  const prior = attempts.get(key)
  // A replayed start cannot reopen a completed execution.
  const keep =
    prior &&
    (prior.seq >= observation.seq || (prior.state !== 'running' && observation.state === 'running'))
  attempts.set(key, keep ? { ...observation, ...prior } : { ...prior, ...observation })
  history.set(step, attempts)
}

function observe(history: History, event: FleetEvent) {
  const observed = { seq: event.pairseq, observedAt: event.time, source: event.source }
  if (event.type === 'pair.fleet.v1.telemetry.row' && event.data.type === 'step') {
    const { step, round, attempt, kind, status } = event.data
    record(history, {
      ...observed,
      step,
      ...(round !== undefined && { round }),
      attempt,
      kind,
      state: status,
      measurement: event.data,
    })
  } else if (isStepEvent(event)) {
    record(history, { ...observed, state: 'running', ...event.data })
  } else if (event.type === FLEET_V2_SNAPSHOT || event.type === 'pair.fleet.v1.run.snapshot') {
    for (const { executions, ...step } of event.data.steps) {
      if (executions && step.state !== 'pending') {
        record(history, { ...observed, ...step, attempt: executions })
      }
    }
  }
}

// Resolve the diagnosis only after folding any explicit outcome for this attempt.
function withFaultOutcome(attempt: Attempt): Attempt {
  const { fault, state } = attempt
  if (!fault || state !== 'running') return attempt
  return {
    ...attempt,
    state: 'failed',
    reason: [fault.kind, fault.detail].filter(Boolean).join(' — '),
  }
}

type AttemptView = Omit<Attempt, 'measurement' | 'seq' | 'observedAt' | 'source'> &
  Partial<
    Pick<
      Measurement,
      'startedAt' | 'durationMs' | 'tokens' | 'findingCounts' | 'engine' | 'model' | 'uses'
    >
  >

function attemptView(attempt: Attempt): AttemptView {
  const { measurement, ...outcome } = without(attempt, 'seq', 'observedAt', 'source')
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
  const projected = new Map(Object.entries(run.steps))
  const names = new Set([...projected.keys(), ...history.keys()])
  const steps = Array.from(names, name => {
    const step = projected.get(name)
    if (step && (step.kind === 'loop' || (!step.kind && loops.has(name)))) {
      history.delete(step.step)
      return { ...step, attempts: [] }
    }
    if (step?.attempt && step.state !== 'pending') {
      record(history, { ...without(step, 'startedAt', 'endedAt'), attempt: step.attempt })
    }
    const attempts = Array.from(history.get(name)?.values() ?? [], withFaultOutcome).sort(
      (a, b) => (a.round ?? 0) - (b.round ?? 0) || a.attempt - b.attempt,
    )
    const latest = attempts.at(-1)
    const current = currentStep(step, latest)
    return { ...current, attempts: attempts.map(attemptView) }
  })
  return { steps, workflowProgress: run.progress ?? null, ...metrics(history) }
}

function currentStep(
  step: StepProjection | undefined,
  latest: Attempt | undefined,
): StepProjection {
  if (!step) return without(latest!, 'measurement')
  if (!latest) return step
  const same = step.round === latest.round && step.attempt === latest.attempt
  if (same) return { ...step, ...without(latest, 'measurement') }
  return latest.seq > step.seq ? without(latest, 'measurement') : step
}
