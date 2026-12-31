import { type EscalationRule, type KindName, type Step } from '../grammar'
import { settle, stepKind, type StepKind, type StepResult, type StepStatus } from '../kinds'
import { withoutWait } from './backoff'
import { advanceLoop, observeExhaustion, shouldAdvanceLoop, stopKilledLoop } from './loop'
import { mergeOutputs, resultOutputs } from './outputs'
import {
  alignmentResult,
  applyReturn,
  classifiedAfterRecord,
  countsHistory,
  exhaustedResolution,
  reviewFindingCounts,
  reviewOrigins,
  routeConflict,
} from './review'
import { explicitEscalation, fallbackOf, loopRound, pendingOf } from './settle'
import {
  boundedHandoff,
  frozenWorkflow,
  launchable,
  requireState,
  resultDir,
  writeResult,
  writeState,
} from './store'
import {
  applySupervisorAction,
  isSupervisorKill,
  killedBySupervisor,
  matchesSupervisorRun,
  saveWithSupervisedExhaustion,
  superviseStep,
} from './supervise'
import {
  type FindingCounts,
  type Progress,
  type RecordOptions,
  type RunDirectory,
  type RunStateFile,
  type StepExecutionIdentity,
  type StepLaunch,
  type StepRecord,
  type SupervisorEvent,
  executionHistory,
  executionOf,
} from './types'

/** Preserve the confirmed result before the host attempts a remote state write. */
export async function stageSuccess(
  run: RunDirectory,
  id: string,
  result: StepResult,
  execution: StepExecutionIdentity = {},
): Promise<void> {
  const state = requireState(run)
  const step = state.steps[id]
  if (step?.state !== 'running' || step.pendingSuccess !== undefined) return
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      [id]: { ...step, pendingSuccess: boundedHandoff(result), ...executionOf(execution) },
    },
  })
}

/** The `state.json` entry of a settled result. */
export function recordOf(
  { status, summary, reason, detail }: StepResult,
  outputs: Record<string, unknown>,
  round: number | undefined,
  previous: StepRecord | undefined,
): StepRecord {
  return {
    state: status,
    ...(round !== undefined && { round }),
    // #918: a settled attempt waits for nothing.
    ...executionHistory(previous && withoutWait(previous)),
    summary,
    ...(reason !== undefined && { reason }),
    ...(detail !== undefined && { detail }),
    outputs,
  }
}

export function retryAfter(status: StepStatus, previous?: StepRecord, invalidate?: boolean) {
  if (status === 'ok') return {}
  const retryBoardStatus =
    previous?.retryBoardStatus ??
    (invalidate ? previous?.pendingSuccess?.['boardStatus'] : undefined)
  return {
    ...(status === 'failed' && !invalidate ? pendingOf(previous) : {}),
    ...(typeof retryBoardStatus === 'string' && { retryBoardStatus }),
  }
}

export const recordOptions = (value: string | RecordOptions | undefined): RecordOptions =>
  typeof value === 'string' ? { output: value } : (value ?? {})

export function checkAttempt(
  id: string,
  step: StepRecord | undefined,
  attempt: number | undefined,
): void {
  if (attempt !== undefined && (step?.state !== 'running' || step.executions !== attempt))
    throw new Error(`step-not-reserved: ${id} attempt ${attempt} is no longer running`)
}

/** Keep the chosen fallback if the launch is interrupted or its process retries. */
export async function recordContextFallback(
  run: RunDirectory,
  { id, attempt }: StepLaunch,
  contextFallback: string,
): Promise<void> {
  const state = requireState(run)
  const step = state.steps[id]
  checkAttempt(id, step, attempt)
  await writeState(run, {
    ...state,
    steps: { ...state.steps, [id]: { ...step!, contextFallback } },
  })
}

export function observeEscalation(
  run: RunDirectory,
  {
    id,
    round,
    unresolved,
  }: { id: string; round: number | undefined; unresolved: string | undefined },
  step: Step,
  result: StepResult,
): void {
  const { status, summary, reason } = result
  const rule: EscalationRule | undefined = unresolved
    ? { do: 'stop', comment: unresolved }
    : explicitEscalation(step, status)
  if (status !== 'ok' && rule !== undefined)
    run.observeOutcome?.({
      id,
      status,
      rule,
      summary,
      ...(round !== undefined && { round }),
      ...(reason !== undefined && { reason }),
    })
}

/** Replay only the reservation for which the host durably accepted the directive. */
export async function replaySupervisorDirective(
  run: RunDirectory,
  event: Pick<SupervisorEvent, 'run' | 'diagnosis'>,
  directive: unknown,
): Promise<void> {
  const { step, attempt, round } = event.run
  const state = requireState(run)
  if (!matchesSupervisorRun(run, state, event.run)) return
  const saved = state.steps[step]
  if (saved?.state === 'exhausted' && saved.round === round && isSupervisorKill(directive)) {
    await writeState(run, {
      ...state,
      steps: { ...state.steps, [step]: killedBySupervisor(saved) },
    })
    return
  }
  if (saved?.state !== 'running' || saved.executions !== attempt || saved.round !== round) return
  await record(run, step, event.diagnosis, { attempt, recoveredDirective: directive })
}

export function recordedProgress(
  state: RunStateFile,
  { steps, loops }: Progress,
  outputs: StepRecord['outputs'],
  counts: RunStateFile['findingCounts'],
): RunStateFile {
  return {
    ...state,
    steps,
    ...(counts !== undefined && { findingCounts: counts }),
    ...(loops !== undefined && { loops, latest: mergeOutputs(state.latest, outputs) }),
  }
}

export async function saveRecordedProgress(
  run: RunDirectory,
  state: RunStateFile,
  outer: Step | undefined,
  data: {
    kind: { name: KindName }
    step: Step
    settled: StepResult
    progress: Progress
    options: RecordOptions
    outputs: StepRecord['outputs']
    stepId: string
    round: number | undefined
    findingCounts: FindingCounts | undefined
  },
) {
  const { kind, settled, progress, options, outputs, stepId, round, findingCounts } = data
  const updated = await classifiedAfterRecord(run, state, outer, {
    kind,
    result: settled,
    progress,
    options,
  })
  const recorded = recordedProgress(
    updated,
    progress,
    outputs,
    countsHistory(state, stepId, round, findingCounts),
  )
  await writeState(run, applyReturn(frozenWorkflow(run), recorded, data.step, settled))
}

export async function saveSupervisedProgress(
  run: RunDirectory,
  state: RunStateFile,
  outer: Step | undefined,
  outcome: Parameters<typeof saveRecordedProgress>[3],
) {
  await saveWithSupervisedExhaustion(run, state, outcome.progress, () =>
    saveRecordedProgress(run, state, outer, outcome),
  )
}

export function recordedStepEntry(
  previous: StepRecord | undefined,
  options: RecordOptions,
  {
    settled,
    outputs,
    round,
    findingCounts,
  }: Pick<
    Parameters<typeof saveRecordedProgress>[3],
    'settled' | 'outputs' | 'round' | 'findingCounts'
  >,
) {
  return {
    ...recordOf(settled, outputs ?? {}, round, previous),
    ...(findingCounts !== undefined && { findingCounts }),
    ...executionOf(previous?.pendingSuccess === undefined ? options : previous),
    ...fallbackOf(previous),
    ...retryAfter(settled.status, previous, options.invalidatePendingSuccess),
  }
}

export function settledStepResult(
  step: Step,
  result: unknown,
  state: RunStateFile,
  kind: StepKind,
): StepResult {
  const settled = settle(kind, result)
  return alignmentResult(step, reviewOrigins(step, boundedHandoff(settled), state), state)
}

export async function record(
  run: RunDirectory,
  stepId: string,
  result: unknown,
  outputOrOptions?: string | RecordOptions,
): Promise<StepResult> {
  const options = recordOptions(outputOrOptions)
  const state = requireState(run)
  const previous = state.steps[stepId]
  checkAttempt(stepId, previous, options.attempt)
  const { step, outer, childId } = launchable(run, stepId)
  const kind = stepKind(step.kind, step)
  const settled = routeConflict(run, step, settledStepResult(step, result, state, kind))
  const round = childId === undefined ? undefined : loopRound(state, outer)
  await writeResult(run, resultDir(run, stepId, round), settled, options.output)
  const outputs = resultOutputs(kind.outputs, settled)
  const findingCounts = reviewFindingCounts(step, outputs, state)
  const entry = recordedStepEntry(previous, options, { settled, outputs, round, findingCounts })
  const directive = await superviseStep(run, state, stepId, {
    result: settled,
    recovered: options.recoveredDirective,
  })
  const initial: Progress = { steps: { ...state.steps, [stepId]: entry }, loops: state.loops }
  const action = applySupervisorAction(initial, stepId, entry, { directive, step })
  const progress: Progress =
    shouldAdvanceLoop(settled.reason, childId, outer, action) && outer?.kind === 'loop'
      ? await advanceLoop(
          { state, outer, child: step, status: settled.status, outputs },
          initial.steps,
          options.evaluateUntil ?? run.evaluateUntil,
        )
      : initial
  stopKilledLoop(progress, action, outer)
  await saveSupervisedProgress(run, state, outer, {
    kind,
    step,
    settled,
    progress,
    options,
    outputs,
    stepId,
    round,
    findingCounts,
  })
  run.emit?.({ event: 'step-end', step: stepId, status: settled.status })
  const unresolved = exhaustedResolution(state, step)
  if (!action) observeEscalation(run, { id: stepId, round, unresolved }, step, settled)
  observeExhaustion(run, progress)
  return settled
}
