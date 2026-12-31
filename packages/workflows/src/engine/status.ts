import { join } from 'node:path'
import { AGENT_HOST_WRITES_UNVERIFIED } from '../diagnosis'
import { readResult } from '../dispatch'
import { addressedSteps, cardStateOf, type Step, type Workflow } from '../grammar'
import { stepKind, type StepResult } from '../kinds'
import { finalState, haltFor, processPause, retryContinuedFailure, stepSettled } from './settle'
import { frozenWorkflow, readState, requireState, resultDir } from './store'
import type { RunDirectory, RunStateFile, StepRecord } from './types'

/** The loop parked at max, when `--more-rounds` may reopen it. */
export function parkedLoop(state: RunStateFile, workflow: Workflow, moreRounds: number) {
  const stopped = stoppedLoop(workflow, state)
  if (stopped?.run !== 'parked') throw new Error('more-rounds-invalid: no loop is parked at max')
  if (!Number.isInteger(moreRounds) || moreRounds < 1)
    throw new Error('more-rounds-invalid: pass a positive integer')
  return stopped
}

/** The first unfinished step, when it is a loop stopped at max. */
export function stoppedLoop(workflow: Workflow, state: RunStateFile) {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  if (step?.kind !== 'loop') return undefined
  const loop = state.loops?.[step.id]
  if (!loop?.exhausted) return undefined
  const run = haltFor(step, state.steps[step.id]?.state, state.steps[step.id]?.reason)
  return run === undefined ? undefined : { step, loop, run }
}

/** The status a resumed run ends in without launching anything; undefined when steps remain. */
export function settledStatus(
  workflow: Workflow,
  state: RunStateFile,
): 'failed' | 'parked' | 'complete' | undefined {
  if (Object.values(state.steps).some(step => step.reason === 'supervisor-kill')) return 'failed'
  if (Object.values(state.steps).some(step => step.reason === AGENT_HOST_WRITES_UNVERIFIED))
    return 'parked'
  if (processPause(state) !== undefined) return undefined
  const exhausted = stoppedLoop(workflow, state)
  if (exhausted !== undefined) return exhausted.run
  return runIsDone(workflow, state) &&
    !workflow.steps.some(step => retryContinuedFailure(step, state.steps[step.id]?.state))
    ? 'complete'
    : undefined
}

export const runIsDone = ({ steps }: Workflow, state: RunStateFile): boolean =>
  steps.every(step => stepSettled(step, state.steps[step.id]?.state)) &&
  finalState(state, steps) === 'done'

export function completedRun(
  run: RunDirectory,
  identity: { card: string; workflow: string },
): boolean {
  const state = readState(run)
  return (
    state !== undefined &&
    state.card === identity.card &&
    state.workflow.name === identity.workflow &&
    settledStatus(frozenWorkflow(run), state) === 'complete'
  )
}

// Older runs saved the failed transition and the original agent result separately.
export const legacyReadyFailure = (saved: StepRecord) =>
  saved.state === 'failed' &&
  saved.reason === 'result-not-confirmed' &&
  /^card state .+ not set: /.test(saved.detail ?? '')

export function pendingTransitionResult(
  run: RunDirectory,
  step: Step,
  saved?: StepRecord,
): StepResult | undefined {
  if (saved === undefined || step.kind === 'loop') return undefined
  if (saved.pendingSuccess !== undefined) return saved.pendingSuccess
  if (cardStateOf(step)?.state !== 'Ready' || !legacyReadyFailure(saved)) return undefined
  const log = join(resultDir(run, step.id, undefined), 'output.log')
  if (!run.files.existsSync(log)) return undefined
  const result = readResult(run.files.readFileSync(log), stepKind(step.kind, step))
  return result.status === 'ok' ? result : undefined
}

export function stagedBoardStatus(
  run: RunDirectory,
  state: RunStateFile,
  steps: readonly Step[],
): string | undefined {
  for (const step of steps) {
    const saved = state.steps[step.id]
    const status =
      saved?.retryBoardStatus ?? pendingTransitionResult(run, step, saved)?.['boardStatus']
    if (typeof status === 'string') return status
  }
  return undefined
}

/** The board status used to reselect unfinished refinement or a staged transition. */
export function pendingBoardStatus(
  run: RunDirectory,
  identity: { card: string; workflow: string },
  draftBoardStatus?: string,
): string | undefined {
  const state = readState(run)
  if (state?.card !== identity.card || state.workflow.name !== identity.workflow) return undefined
  const workflow = frozenWorkflow(run)
  const { steps } = workflow
  const staged = stagedBoardStatus(run, state, steps)
  if (staged !== undefined) return staged
  if (
    draftBoardStatus !== undefined &&
    steps.some(step => {
      const saved = state.steps[step.id]
      return (
        (step.kind === 'refine-story' || step.kind === 'plan-tasks') &&
        saved !== undefined &&
        saved.state !== 'skipped' &&
        (saved.state === 'ok' || Boolean(saved.executions))
      )
    }) &&
    settledStatus(workflow, state) !== 'complete'
  )
    return draftBoardStatus
  return undefined
}

/** The latest successful refinement before a task-planning step. */
export function priorRefinement(
  run: RunDirectory,
  id: string,
): { outputs: StepRecord['outputs'] } | undefined {
  const state = requireState(run)
  let refinement: { outputs: StepRecord['outputs'] } | undefined
  for (const step of addressedSteps(frozenWorkflow(run))) {
    if (step.id === id) break
    const saved = state.steps[step.id]
    if (step.kind === 'refine-story' && saved?.state === 'ok')
      refinement = { outputs: saved.outputs }
  }
  return refinement
}
