import {
  AGENT_HOST_WRITES_UNVERIFIED,
  ENGINE_CREDITS_EXHAUSTED,
  LOOP_CONDITION_FAULT,
} from '../diagnosis'
import {
  escalationAction,
  untilOnMax,
  type EscalationRule,
  type KindName,
  dependenciesOf,
  type Step,
  type Workflow,
} from '../grammar'
import { fieldsOf, kindOf } from '../kinds'
import {
  type Halt,
  type PendingResult,
  type RunStateFile,
  type SkippedStep,
  type StepExecutionIdentity,
  type StepRecord,
  type StepState,
  executionOf,
} from './types'

export const HALTED: Partial<Record<StepState, Halt>> = {
  failed: 'failed',
  blocked: 'parked',
  'needs-decision': 'parked',
  exhausted: 'parked',
}

/** A rule declared under `escalate` for the recorded outcome. */
export const explicitEscalation = (
  step: Step,
  status: StepState | undefined,
): EscalationRule | undefined =>
  status === 'failed' ||
  status === 'blocked' ||
  status === 'needs-decision' ||
  status === 'exhausted'
    ? step.escalate?.[status]
    : undefined

/** An outcome that lets execution move past this top-level step. */
export function stepSettled(step: Step, status: StepState | undefined): boolean {
  const action = escalationAction(explicitEscalation(step, status))
  return (
    status === 'ok' ||
    status === 'skipped' ||
    (action ?? (status === 'failed' ? step['on-failed'] : undefined)) === 'continue'
  )
}

export const retryContinuedFailure = (step: Step, status: StepState | undefined): boolean =>
  status === 'failed' && stepSettled(step, status)

export function haltFor(
  step: Step,
  status: StepState | undefined,
  reason?: string,
): Halt | undefined {
  return status === 'exhausted' && reason !== 'loop-condition' && untilOnMax(step) === 'fail'
    ? 'failed'
    : HALTED[status ?? 'pending']
}

/** Without a rule, a failed child remains part of normal loop convergence. */
export const childSettled = (child: Step, status: StepState | undefined): boolean =>
  stepSettled(child, status) || (status === 'failed' && child.escalate?.failed === undefined)

/** The state of a run with nothing left to launch: the last step decides. */
export const finalState = (
  state: RunStateFile,
  steps: readonly Step[],
): 'failed' | 'done' | 'parked' => {
  if (processPause(state) !== undefined) return 'parked'
  return state.steps[steps[steps.length - 1]?.id ?? '']?.state === 'failed' ? 'failed' : 'done'
}

export const pick = (
  produced: Record<string, unknown>,
  kind: KindName,
): Record<string, unknown> => {
  const declared = fieldsOf(kindOf(kind).inputs)
  return Object.fromEntries(
    Object.entries(produced).filter(([name, value]) =>
      declared.length > 0 ? declared.includes(name) : typeof value !== 'object',
    ),
  )
}

/** A reserved retry or kept result keeps its existing attempt number. */
export const launches = (state: RunStateFile, id: string): number => {
  const { executions = 0, pendingResult, waitingForRetry } = state.steps[id] ?? {}
  return waitingForRetry?.attempt ?? (pendingResult === undefined ? executions + 1 : executions)
}

/** The loop child that is next, with its id. */
export function loopChild(
  state: RunStateFile,
  step: Step,
): { child: Step & { kind: KindName }; id: string } {
  const child = step.steps?.find(
    one => !childSettled(one, state.steps[`${step.id}/${one.id}`]?.state),
  )
  if (child === undefined) throw new Error(`run-state-unreadable: loop ${step.id} has no next step`)
  if (child.kind === 'loop') throw new Error('nested loop is not launchable')
  return { child: child as Step & { kind: KindName }, id: `${step.id}/${child.id}` }
}

/** The approval awaiting an answer at the run's current position. */
export function stoppedApproval(workflow: Workflow, state: RunStateFile): string | undefined {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  if (step === undefined) return undefined
  if (step.kind === 'loop' && state.steps[step.id]?.state !== 'running') return undefined
  const { child, id } = step.kind === 'loop' ? loopChild(state, step) : { child: step, id: step.id }
  const status: string | undefined = state.steps[id]?.state
  return child.kind === 'approval' && (status === 'needs-decision' || status === 'needs-human')
    ? id
    : undefined
}

export function pausesForProcess(reason: unknown): boolean {
  return (
    reason === AGENT_HOST_WRITES_UNVERIFIED ||
    reason === ENGINE_CREDITS_EXHAUSTED ||
    reason === LOOP_CONDITION_FAULT
  )
}

export function processPause(state: RunStateFile) {
  return Object.values(state.steps).find(step => pausesForProcess(step.reason))
}

export function haltAt(state: RunStateFile, step: Step, approval?: string): Halt | undefined {
  if (processPause(state) !== undefined) return 'parked'
  const halted =
    step.id === approval
      ? undefined
      : haltFor(step, state.steps[step.id]?.state, state.steps[step.id]?.reason)
  if (halted !== undefined || step.kind !== 'loop') return halted
  const { child, id } = loopChild(state, step)
  return id === approval ? undefined : haltFor(child, state.steps[id]?.state)
}

/** Observe the frozen workflow without reserving a step or writing the checkpoint. */
export function checkpointCanResume(workflow: Workflow, state: RunStateFile): boolean {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  return step !== undefined && haltAt(state, step) === undefined
}

export const pendingOf = (saved?: Pick<StepRecord, 'pendingSuccess'>) =>
  saved?.pendingSuccess === undefined ? {} : { pendingSuccess: saved.pendingSuccess }

export const pendingResultOf = (saved?: { readonly pendingResult?: PendingResult | undefined }) =>
  saved?.pendingResult === undefined ? {} : { pendingResult: saved.pendingResult }

export const interruptedOf = (saved?: StepRecord) =>
  saved?.state === 'running' || saved?.interrupted === true ? { interrupted: true as const } : {}

export const fallbackOf = (saved?: Pick<StepRecord, 'contextFallback'>) =>
  saved?.contextFallback === undefined ? {} : { contextFallback: saved.contextFallback }

export const retryBoardStatusOf = (saved?: Pick<StepRecord, 'retryBoardStatus'>) =>
  saved?.retryBoardStatus === undefined ? {} : { retryBoardStatus: saved.retryBoardStatus }

export const awaitingTransition = (saved?: StepRecord) =>
  saved?.pendingSuccess !== undefined || saved?.retryBoardStatus !== undefined

/** The top-level step a launch belongs to: a loop child launches as `<loop>/<child>`. */
export const topLevelId = (id: string, steps: readonly Step[]): string =>
  steps.find(step => step.kind === 'loop' && id.startsWith(`${step.id}/`))?.id ?? id

export const dependenciesSettled = (
  step: Step,
  steps: readonly Step[],
  state: RunStateFile,
): boolean =>
  dependenciesOf(step, steps).every(id => {
    const one = steps.find(item => item.id === id)
    return one === undefined || stepSettled(one, state.steps[id]?.state)
  })

/** The halt of a run whose pending steps stopped: `failed` outranks `parked`. */
export function haltedRun(
  state: RunStateFile,
  pending: readonly Step[],
  approval?: string,
): Halt | undefined {
  const halts = pending.map(one => haltAt(state, one, approval))
  if (halts.includes('failed')) return 'failed'
  return halts.includes('parked') ? 'parked' : undefined
}

export const seen = (skipped: SkippedStep[]) => (skipped.length > 0 ? { skipped } : {})

export const loopRound = (state: RunStateFile, outer: Step | undefined): number | undefined =>
  state.loops?.[outer?.id ?? '']?.round

export const stagedExecutionOf = (saved?: StepRecord): StepExecutionIdentity =>
  saved?.pendingSuccess === undefined ? {} : executionOf(saved)
