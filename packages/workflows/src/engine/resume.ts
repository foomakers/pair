import { addressedSteps, type Step, type Workflow } from '../grammar'
import {
  configurationWarnings,
  frozenConfiguration,
  loopMax,
  reconfigured,
  workflowWarnings,
} from './configuration'
import { exhaustedFault, legacyBudget } from './fault'
import {
  childSettled,
  fallbackOf,
  interruptedOf,
  pausesForProcess,
  pendingResultOf,
  retryBoardStatusOf,
  stepSettled,
} from './settle'
import { parkedLoop, pendingTransitionResult, runIsDone, settledStatus } from './status'
import {
  frozenWorkflow,
  migrateRunTelemetry,
  migrateStateStatuses,
  withRunInstance,
  writeState,
} from './store'
import {
  type RunDirectory,
  type RunStateFile,
  type StartOptions,
  type Started,
  type StepRecord,
  type StepReplay,
  executionHistory,
  executionOf,
} from './types'

/** `--more-rounds`: reopens the loop parked at max with the extra rounds granted. */
export function withMoreRounds(
  state: RunStateFile,
  workflow: Workflow,
  options: StartOptions & { readonly moreRounds: number },
): RunStateFile {
  const { step, loop } = parkedLoop(state, workflow, options.moreRounds)
  const { id } = step
  const grants = [
    ...(loop.grants ?? []),
    {
      rounds: options.moreRounds,
      by: options.requestedBy ?? 'unknown',
      at: (options.now ?? new Date()).toISOString(),
    },
  ]
  const children = step.steps ?? []
  return {
    ...state,
    loops: {
      ...state.loops,
      [id]: {
        ...loop,
        round: loop.round + 1,
        max: loop.round + options.moreRounds,
        exhausted: false,
        untilHistoryOffset: loop.untilHistory?.length ?? 0,
        grants,
      },
    },
    steps: {
      ...state.steps,
      [id]: { state: 'running' },
      ...Object.fromEntries(
        children.map(child => [
          `${id}/${child.id}`,
          {
            state: 'pending',
            executions: 0,
            ...executionHistory(state.steps[`${id}/${child.id}`]),
          },
        ]),
      ),
    },
  }
}

export async function resume(
  run: RunDirectory,
  existing: RunStateFile,
  source: { readonly text: string; readonly file: string },
  options: StartOptions,
): Promise<Started> {
  const warnings = workflowWarnings(run, existing, source, options.card)
  const { saved, telemetryWarning } = await upgradeRun(run, existing)
  const diagnostics = { warnings, ...telemetryWarning }
  let state = saved
  const workflow = frozenWorkflow(run)
  const { configuration } = options
  if (options.moreRounds !== undefined) parkedLoop(state, workflow, options.moreRounds)
  if (configuration !== undefined && options.reconfigure === true)
    state = await reconfigured(run, state, configuration)
  else warnings.push(...configurationWarnings(run, state, configuration))
  if (options.moreRounds !== undefined)
    state = withMoreRounds(state, workflow, { ...options, moreRounds: options.moreRounds })
  if (options.replay !== undefined) state = replayFrom(run, state, options.replay)
  const settled = settledStatus(workflow, state)
  if (settled === undefined) {
    const reopened = { ...state, steps: reopenedSteps(run, state, workflow) }
    await options.checkResume?.(reopened, workflow)
    await writeResumedState(run, reopened, options.gateTimeoutFallback)
    return { status: 'resumed', ...diagnostics }
  }
  if (state !== saved) await writeState(run, state)
  return { status: settled, ...diagnostics }
}

async function upgradeRun(run: RunDirectory, existing: RunStateFile) {
  const saved = await migrateStateStatuses(run, existing)
  if (run.telemetryRoot !== undefined) return { saved }
  const warning = await migrateRunTelemetry(run)
  return { saved, telemetryWarning: warning === undefined ? {} : { telemetryWarning: warning } }
}

function writeResumedState(
  run: RunDirectory,
  state: RunStateFile,
  fallback: StartOptions['gateTimeoutFallback'],
) {
  const gateTimeoutFallback = state.gateTimeoutFallback ?? fallback
  const resumed = {
    ...state,
    ...(gateTimeoutFallback !== undefined && { gateTimeoutFallback }),
  }
  return writeState(run, run.telemetryRoot === undefined ? resumed : withRunInstance(resumed, run))
}

export function replayFrom(
  run: RunDirectory,
  state: RunStateFile,
  replay: StepReplay,
): RunStateFile {
  const steps = frozenWorkflow(run).steps
  const from = steps.findIndex(step => step.id === replay.from)
  if (from < 0) throw new Error('run-replay-invalid: expected a top-level step')
  const records = { ...state.steps }
  const loops = { ...state.loops }
  for (const step of steps.slice(from)) {
    records[step.id] = { state: 'pending', ...executionHistory(records[step.id]) }
    if (step.kind === 'loop') {
      loops[step.id] =
        returnedLoop(frozenWorkflow(run), step.id) && loops[step.id] !== undefined
          ? loops[step.id]!
          : { round: 1, max: loopMax(frozenConfiguration(run), step) }
      for (const child of step.steps ?? []) {
        const id = `${step.id}/${child.id}`
        records[id] = { state: 'pending', ...executionHistory(records[id]) }
      }
    }
  }
  return { ...state, steps: records, loops, latest: {}, replay }
}

// A failed fix or an interrupted fix/final gate retries earlier failed reviews.
export function retryEarlierReviews(state: RunStateFile, step?: Step, last?: Step): boolean {
  if (step === undefined) return false
  const status = state.steps[step.id]?.state
  const interrupted = status === 'pending' || status === 'running'
  if (step.kind === 'fix') return status === 'failed' || interrupted
  return step === last && step.kind === 'gate' && interrupted
}

// An interrupted or stopped step runs again. Continued outcomes usually stay recorded.
// A finished run or a failed final gate also retries top-level continued failures.
export function reopenedSteps(
  run: RunDirectory,
  state: RunStateFile,
  workflow: Workflow,
): Record<string, StepRecord> {
  const topLevel = new Set(workflow.steps.map(step => step.id))
  const steps = new Map(addressedSteps(workflow).map(step => [step.id, step]))
  const last = workflow.steps.at(-1)
  const failedFinalGate = last?.kind === 'gate' && state.steps[last.id]?.state === 'failed'
  const stoppedAt = workflow.steps.findIndex(
    step => !stepSettled(step, state.steps[step.id]?.state),
  )
  const retryReview = retryEarlierReviews(state, workflow.steps[stoppedAt], last)
  const retryFailedSteps =
    runIsDone(workflow, state) || failedFinalGate
      ? topLevel
      : new Set(
          workflow.steps
            .filter(
              (step, index) =>
                step === last || (retryReview && index < stoppedAt && step.kind === 'review'),
            )
            .map(step => step.id),
        )
  return Object.fromEntries(
    Object.entries(state.steps).map(([id, saved]) => {
      const step = steps.get(id)
      const child = !topLevel.has(id)
      if (preserveOnResume(saved, step, child, retryFailedSteps.has(id))) return [id, saved]
      return [id, reopenStep(run, saved, child ? undefined : step, step?.retries)]
    }),
  )
}

export function preserveOnResume(
  saved: StepRecord,
  step: Step | undefined,
  child: boolean,
  retry: boolean,
) {
  if (pausesForProcess(saved.reason)) return false
  if (saved.state === 'ok') return true
  return (
    saved.state !== 'skipped' &&
    (saved.state !== 'failed' || !retry) &&
    step !== undefined &&
    (child ? childSettled(step, saved.state) : stepSettled(step, saved.state))
  )
}

export function reopenStep(
  run: RunDirectory,
  saved: StepRecord,
  step: Step | undefined,
  retries: number | undefined,
): StepRecord {
  if (exhaustedFault(saved, retries)) return saved
  const pendingSuccess =
    step === undefined ? saved.pendingSuccess : pendingTransitionResult(run, step, saved)
  const remainingRetries = saved.remainingRetries ?? legacyBudget(saved, retries)
  return {
    state: 'pending',
    ...executionHistory(saved),
    ...interruptedOf(saved),
    ...pendingResultOf(saved),
    ...(remainingRetries !== undefined && { remainingRetries }),
    ...retryBoardStatusOf(saved),
    ...(pendingSuccess !== undefined && {
      pendingSuccess,
      ...executionOf(saved),
      ...fallbackOf(saved),
    }),
  }
}

export function returnedLoop(workflow: Workflow, id: string): boolean {
  const index = workflow.steps.findIndex(step => step.id === id)
  return workflow.steps.some((step, end) => {
    const from = workflow.steps.findIndex(candidate => candidate.id === step.return?.step)
    return step.return !== undefined && from <= index && index < end
  })
}
