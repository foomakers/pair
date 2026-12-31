import {
  addressedSteps,
  ENGINE_CREDITS_EXHAUSTED,
  escalationAction,
  explicitEscalation,
  stepSettled,
  stoppedLoop,
  type RunState,
  type RunStateFile,
  type Step,
  type StepRecord,
  type Workflow,
} from '@pair/workflows'
import { PARKED_STEP_STATES, type FleetEvent, type FleetEventType } from '../protocol/types'
import type { SanitizedFleetEvent } from '../redaction/sanitize'

export interface RunObservation {
  readonly source: string
  readonly state: RunStateFile
  readonly workflow: Workflow
}

export interface RunnerIdentity {
  readonly runnerId: string
  readonly bootId: string
}

export const runEnvelope = (
  { runnerId, bootId }: RunnerIdentity,
  { repo, runId, instanceId }: { repo: `${string}/${string}`; runId: string; instanceId: string },
  now: number,
) => ({
  specversion: '1.0' as const,
  source: `pair-runner/${runnerId}`,
  time: new Date(now).toISOString(),
  subject: `${repo}/${runId}/${instanceId}`,
  pairrunner: runnerId,
  pairboot: bootId,
  pairrepo: repo,
  pairrun: runId,
  pairinstance: instanceId,
})

type TransitionType = Extract<FleetEventType, `pair.fleet.v1.${'run' | 'step'}.${string}`>
type Transition = {
  [Type in Exclude<TransitionType, 'pair.fleet.v1.run.snapshot'>]: Pick<
    FleetEvent<Type>,
    'type' | 'data'
  >
}[Exclude<TransitionType, 'pair.fleet.v1.run.snapshot'>]

const isParked = (
  state: StepRecord['state'] | undefined,
): state is (typeof PARKED_STEP_STATES)[number] =>
  PARKED_STEP_STATES.some(status => status === state)

export function runStatus({ state, workflow }: RunObservation): RunState {
  const saved = Object.values(state.steps)
  if (saved.some(step => step.reason === 'supervisor-kill')) return 'failed'
  if (saved.some(step => step.reason === ENGINE_CREDITS_EXHAUSTED)) return 'parked'
  const stopped = stoppedLoop(workflow, state)
  if (stopped) return stopped.run
  const halted = haltedStatus(workflow, state)
  if (halted) return halted
  if (workflow.steps.every(step => stepSettled(step, state.steps[step.id]?.state))) {
    return state.steps[workflow.steps.at(-1)?.id ?? '']?.state === 'failed' ? 'failed' : 'done'
  }
  return 'running'
}

function haltedStatus(workflow: Workflow, state: RunStateFile): 'failed' | 'parked' | undefined {
  const held = addressedSteps(workflow).filter(step => {
    const status = state.steps[step.id]?.state
    if (status === 'failed' && step.id.includes('/') && step.escalate?.failed === undefined)
      return false
    return !stepSettled(step, status)
  })
  if (held.some(step => state.steps[step.id]?.state === 'failed')) return 'failed'
  if (held.some(step => isParked(state.steps[step.id]?.state))) return 'parked'
  return undefined
}

const executionOf = (step: Step, { executions, round }: StepRecord) => ({
  step: step.id,
  kind: step.kind,
  attempt: Math.max(1, executions ?? 1),
  ...(round !== undefined && { round }),
})

function faultTransitions(step: Step, current: StepRecord, previous?: StepRecord) {
  return (current.attempts ?? [])
    .filter(
      fault =>
        !previous?.attempts?.some(
          one => one.attempt === fault.attempt && one.round === fault.round,
        ),
    )
    .map(({ attempt, round: faultRound, ...fault }) => ({
      type: 'pair.fleet.v1.step.fault' as const,
      data: {
        step: step.id,
        kind: step.kind,
        attempt,
        ...(faultRound !== undefined && { round: faultRound }),
        fault,
      },
    }))
}

/** A failed step may also wait, for batch auto-resume: its end is already final. */
const awaitsRetry = (step?: StepRecord) =>
  step?.state === 'running' && step.waitingForRetry !== undefined

function stepChanged(current: StepRecord, previous?: StepRecord): boolean {
  return (
    current.state !== previous?.state ||
    current.executions !== previous?.executions ||
    current.round !== previous?.round ||
    (awaitsRetry(previous) && !awaitsRetry(current))
  )
}

function stepTransitions(step: Step, current: StepRecord, previous?: StepRecord): Transition[] {
  const { state, round } = current
  const changed = stepChanged(current, previous)
  const faults = faultTransitions(step, current, previous)
  if (state === 'pending' || awaitsRetry(current) || !changed) return faults
  if (state === 'running') {
    const data = executionOf(step, current)
    const currentFault = faults.findIndex(
      fault => fault.data.attempt === data.attempt && fault.data.round === round,
    )
    const before = currentFault < 0 ? faults.length : currentFault
    return [
      ...faults.slice(0, before),
      { type: 'pair.fleet.v1.step.started', data },
      ...faults.slice(before),
    ]
  }
  return [...faults, ...stepOutcomes(step, current, state)]
}

function stepOutcomes(
  step: Step,
  current: StepRecord,
  state: FleetEvent<'pair.fleet.v1.step.ended'>['data']['state'],
): Transition[] {
  const { summary, reason } = current
  const execution = executionOf(step, current)
  const action = escalationAction(explicitEscalation(step, state))
  const explanation = { ...(reason !== undefined && { reason }) }
  const ended: Transition = {
    type: 'pair.fleet.v1.step.ended',
    data: { ...execution, state, ...explanation, ...(summary !== undefined && { summary }) },
  }
  return isParked(state) && action !== 'continue'
    ? [
        ended,
        {
          type: 'pair.fleet.v1.step.parked',
          data: { ...execution, state, ...explanation, ...(action !== undefined && { action }) },
        },
      ]
    : [ended]
}

function runStarted({ card, workflow }: RunStateFile): Transition {
  return {
    type: 'pair.fleet.v1.run.started',
    data: { workflow: workflow.name, ...(card && { card }) },
  }
}

function stepChanges({ state, workflow }: RunObservation, prior?: RunObservation) {
  return addressedSteps(workflow).flatMap(step => {
    const current = state.steps[step.id]
    return current ? stepTransitions(step, current, prior?.state.steps[step.id]) : []
  })
}

export function runTransitions(
  run: RunObservation,
  previous: RunObservation | undefined,
  envelope: ReturnType<typeof runEnvelope>,
): SanitizedFleetEvent[] {
  const { state } = run
  const prior = previous?.state.instanceId === state.instanceId ? previous : undefined
  const status = runStatus(run)
  const priorStatus = prior && runStatus(prior)
  const changes: Transition[] = []
  if (prior === undefined || (status === 'running' && priorStatus !== 'running')) {
    changes.push(runStarted(state))
  }
  changes.push(...stepChanges(run, prior))
  if (status !== 'running' && status !== priorStatus) {
    changes.push({ type: 'pair.fleet.v1.run.ended', data: { status } })
  }
  return changes.map(change => ({ ...envelope, ...change }))
}
