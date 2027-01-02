import {
  FLEET_V2_PROGRESS,
  FLEET_V2_PARENT,
  FLEET_V2_SNAPSHOT,
  type FleetEvent,
  type FleetEventType,
} from '../protocol'

type EventOf<Name extends string> = FleetEvent<Extract<FleetEventType, `pair.fleet.v1.${Name}`>>
type SnapshotEvent = EventOf<'run.snapshot'> | FleetEvent<typeof FLEET_V2_SNAPSHOT>
type RunEvent = SnapshotEvent | EventOf<'run.started' | 'run.ended'>
type StepEvent = EventOf<'step.started' | 'step.ended' | 'step.parked' | 'step.fault'>
type Progress = FleetEvent<typeof FLEET_V2_PROGRESS>['data']
type Snapshot = EventOf<'run.snapshot'>['data']

interface Observed {
  readonly seq: number
  /** Runner clock. */
  readonly observedAt: string
  readonly source: string
}

export interface StepProjection extends Observed {
  readonly step: string
  readonly state: Snapshot['steps'][number]['state']
  readonly kind?: string
  readonly attempt?: number
  readonly round?: number
  readonly action?: string
  readonly parkedAt?: string
  readonly fault?: EventOf<'step.fault'>['data']['fault']
  readonly summary?: string
  readonly reason?: string
  readonly startedAt?: string
  readonly endedAt?: string
}

export interface RunProjection extends Observed {
  readonly runnerId: string
  readonly repo: string
  readonly runId: string
  readonly instanceId: string
  readonly snapshotSeq?: number
  readonly progressSeq?: number
  readonly parentSeq?: number
  readonly parentRun?: string
  readonly state: Snapshot['state'] | EventOf<'run.ended'>['data']['status']
  readonly workflow?: { readonly name: string; readonly hash?: string }
  readonly configuration?: { readonly hash: string }
  readonly card?: string
  readonly loops?: NonNullable<Snapshot['loops']>
  readonly progress?: Progress
  readonly summary?: string
  readonly reason?: string
  readonly startedAt?: string
  readonly endedAt?: string
  readonly steps: Readonly<Record<string, StepProjection>>
}

const observed = (event: FleetEvent): Observed => ({
  seq: event.pairseq,
  observedAt: event.time,
  source: event.source,
})

/** Sequence -1 lets a late run.started fill in a run first seen through a step. */
const newRun = (event: FleetEvent): RunProjection => ({
  ...observed(event),
  seq: -1,
  runnerId: event.pairrunner,
  repo: event.pairrepo,
  runId: event.pairrun,
  instanceId: event.pairinstance,
  state: 'running',
  steps: {},
})

function latestSeq(run: RunProjection): number {
  return Math.max(
    run.seq,
    run.progressSeq ?? -1,
    run.parentSeq ?? -1,
    ...Object.values(run.steps).map(step => step.seq),
  )
}

export function without<T extends object, K extends keyof T>(
  value: T,
  ...keys: readonly K[]
): Omit<T, K> {
  const kept = Object.entries(value).filter(([key]) => !keys.includes(key as K))
  return Object.fromEntries(kept) as Omit<T, K>
}

const reopened = (run: RunProjection) => without(run, 'endedAt', 'summary', 'reason')

function withProgress(run: RunProjection, seq: number, progress?: Progress): RunProjection {
  if (seq <= (run.progressSeq ?? run.snapshotSeq ?? -1)) return run
  return { ...without(run, 'progress'), progressSeq: seq, ...(progress && { progress }) }
}

function snapshotRun(run: RunProjection, event: SnapshotEvent): RunProjection {
  const { progress, ...data } = event.data as Snapshot & { progress?: Progress }
  const updated = withProgress(run, event.pairseq, progress)
  const steps = data.steps.map(({ executions, ...step }) => {
    const prior = run.steps[step.step]
    const sameWait =
      prior?.state === step.state &&
      prior.attempt === Math.max(1, executions ?? 1) &&
      prior.round === step.round
    return {
      ...step,
      ...(executions !== undefined && { attempt: executions }),
      ...(sameWait && prior.parkedAt && { attempt: prior.attempt, parkedAt: prior.parkedAt }),
      ...observed(event),
    }
  })
  const newer = Object.values(run.steps).filter(step => step.seq > event.pairseq)
  return {
    ...(data.state === run.state ? updated : reopened(updated)),
    ...data,
    ...observed(event),
    snapshotSeq: event.pairseq,
    steps: Object.fromEntries([...steps, ...newer].map(step => [step.step, step])),
  }
}

function projectRun(run: RunProjection, event: RunEvent): RunProjection {
  switch (event.type) {
    case 'pair.fleet.v1.run.snapshot':
    case FLEET_V2_SNAPSHOT:
      return snapshotRun(run, event)
    case 'pair.fleet.v1.run.started':
      return {
        ...reopened(run),
        ...event.data,
        ...observed(event),
        state: 'running',
        workflow: { ...run.workflow, name: event.data.workflow },
        startedAt: run.startedAt ?? event.time,
      }
    case 'pair.fleet.v1.run.ended': {
      const { status, ...data } = event.data
      return { ...reopened(run), ...data, ...observed(event), state: status, endedAt: event.time }
    }
  }
}

function projectOutcome(
  same: StepProjection | undefined,
  event: EventOf<'step.ended' | 'step.parked'>,
): StepProjection {
  const step = {
    ...(same && without(same, 'parkedAt', 'action')),
    ...event.data,
    ...observed(event),
  }
  // Reconnecting runners replay the same outcome. Only a park can open a wait.
  const prior = same?.state === step.state ? same.parkedAt : undefined
  if (event.type === 'pair.fleet.v1.step.ended') {
    return { ...step, endedAt: event.time, ...(prior && { parkedAt: prior }) }
  }
  if (event.data.action === 'continue') return step
  return { ...step, parkedAt: prior ?? event.time }
}

function projectStep(previous: StepProjection | undefined, event: StepEvent): StepProjection {
  const { attempt, round } = event.data
  const same = previous?.attempt === attempt && previous.round === round ? previous : undefined
  switch (event.type) {
    case 'pair.fleet.v1.step.started':
      return { ...event.data, ...observed(event), state: 'running', startedAt: event.time }
    case 'pair.fleet.v1.step.ended':
    case 'pair.fleet.v1.step.parked':
      return projectOutcome(same, event)
    case 'pair.fleet.v1.step.fault':
      return { ...same, ...event.data, ...observed(event), state: same?.state ?? 'running' }
  }
}

function currentInstance(
  current: RunProjection | undefined,
  event: FleetEvent,
): RunProjection | undefined {
  if (current === undefined) return newRun(event)
  if (current.instanceId === event.pairinstance) return current
  return event.pairseq > latestSeq(current) ? newRun(event) : undefined
}

const isRunEvent = (event: FleetEvent): event is RunEvent =>
  event.type.startsWith('pair.fleet.v1.run.') || event.type === FLEET_V2_SNAPSHOT
export const isStepEvent = (event: FleetEvent): event is StepEvent =>
  event.type.startsWith('pair.fleet.v1.step.')

const isProjectionEvent = (event: FleetEvent) =>
  isRunEvent(event) ||
  isStepEvent(event) ||
  event.type === FLEET_V2_PROGRESS ||
  event.type === FLEET_V2_PARENT

/** The sequence an event must exceed: its step's, else the snapshot that listed every step. */
function seqBefore(run: RunProjection, event: RunEvent | StepEvent): number {
  if (isRunEvent(event)) return run.seq
  return run.steps[event.data.step]?.seq ?? run.snapshotSeq ?? -1
}

/** Apply one event. The run and each step only move forward; an ignored event returns `current`. */
export function project(
  current: RunProjection | undefined,
  event: FleetEvent,
): RunProjection | undefined {
  if (!isProjectionEvent(event)) return current
  const run = currentInstance(current, event)
  if (run === undefined) return current
  if (event.type === FLEET_V2_PROGRESS) return withProgress(run, event.pairseq, event.data)
  if (event.type === FLEET_V2_PARENT)
    return event.pairseq > (run.parentSeq ?? -1)
      ? { ...run, parentSeq: event.pairseq, parentRun: event.data.parentRun }
      : run
  if (event.pairseq <= seqBefore(run, event)) return current
  if (isRunEvent(event)) return projectRun(run, event)
  const { step } = event.data
  return { ...run, steps: { ...run.steps, [step]: projectStep(run.steps[step], event) } }
}

/** Completed units, as in the workflow progress of a local run. */
export function progressOf(run: RunProjection): { done: number; total: number } {
  if (run.progress !== undefined) return run.progress
  const steps = Object.values(run.steps)
  const done = steps.filter(({ state }) => state === 'ok' || state === 'skipped').length
  return { done, total: steps.length }
}
