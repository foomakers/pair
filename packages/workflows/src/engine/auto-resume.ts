import { ENGINE_CREDITS_EXHAUSTED } from '../diagnosis'
import {
  DEFAULT_BACKOFF,
  isTransient,
  retryDelay,
  saveWait,
  waitingFor,
  withoutWait,
  type BackoffPolicy,
} from './backoff'
import { faultStderr, faultText } from './fault'
import type { Step, Workflow } from '../grammar'
import { loopChild, stepSettled, stoppedApproval } from './settle'
import { settledStatus, stoppedLoop } from './status'
import { frozenWorkflow, readState, requireState, writeState } from './store'
import type { RunDirectory, RunStateFile, StepRecord } from './types'

/** #830: automatic resumes of one step after a transient stop. */
export const AUTO_RESUME_RETRIES = 2
/** #830 A1: fixed cool-off before an `engine-credits-exhausted` step is retried. */
export const CREDITS_COOL_OFF_MS = 30 * 60_000

export type ResumeVerdict = 'resume' | 'cool-off' | 'stay'

/**
 * Whether an unattended resume may reopen an unfinished run. The policy lives here, by stop reason,
 * never in YAML. `stoppedAt` is when the run last stopped (ms), for the credits cool-off.
 */
export function autoResume(
  workflow: Workflow,
  state: RunStateFile,
  { stoppedAt, now, policy }: { stoppedAt: number; now: number; policy?: BackoffPolicy },
): ResumeVerdict {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  if (step === undefined || stoppedLoop(workflow, state) !== undefined) return 'stay'
  // An approval re-reads its answers and parks again when none came: resuming it takes no action.
  if (stoppedApproval(workflow, state) !== undefined) return 'resume'
  return stoppedStep(state, step, { stoppedAt, now, policy: policy ?? DEFAULT_BACKOFF })
}

function stoppedStep(
  state: RunStateFile,
  step: Step,
  { stoppedAt, now, policy }: { stoppedAt: number; now: number; policy: BackoffPolicy },
): ResumeVerdict {
  const id = activeId(state, step)
  const saved = state.steps[id]
  // Never launched, or left running by a crash: interrupted, not stopped.
  if (saved === undefined || saved.state === 'pending' || saved.state === 'running') return 'resume'
  if (saved.reason === ENGINE_CREDITS_EXHAUSTED)
    return now - stoppedAt >= CREDITS_COOL_OFF_MS ? 'resume' : 'cool-off'
  return retryable(saved, { stoppedAt, policy }) &&
    (state.autoResumes?.[id] ?? 0) < AUTO_RESUME_RETRIES
    ? 'resume'
    : 'stay'
}

/** Transient, and the provider does not ask for longer than the cap (#922). */
const retryable = (
  saved: StepRecord,
  { stoppedAt, policy }: { stoppedAt: number; policy: BackoffPolicy },
) =>
  transient(saved) && delayOf(saved, 1, policy, { now: stoppedAt, random: () => 0 }) !== undefined

function delayOf(
  saved: StepRecord,
  retry: number,
  policy: BackoffPolicy,
  clock: { now: number; random: () => number },
) {
  const { text, stderr } = stopText(saved)
  return retryDelay(text, retry, policy, { ...clock, stderr })
}

function stopText({ reason, detail, attempts, executions }: StepRecord) {
  const fault = attempts?.at(-1)
  const last = fault && fault.attempt === executions ? fault : undefined
  return {
    text: `${reason ?? ''} ${detail ?? ''}\n${last ? faultText(last) : ''}`,
    stderr: last ? faultStderr(last) : '',
  }
}

const transient = (saved: StepRecord) => {
  const { text, stderr } = stopText(saved)
  return saved.state === 'failed' && isTransient(text, stderr)
}

const activeId = (state: RunStateFile, step: Step) =>
  step.kind === 'loop' && state.steps[step.id]?.state === 'running'
    ? loopChild(state, step).id
    : step.id

/** The run of this card and workflow when it has not completed: it is resumed whatever the card's status. */
export function unfinishedRun(
  run: RunDirectory,
  identity: { card: string; workflow: string },
): { workflow: Workflow; state: RunStateFile } | undefined {
  const state = readState(run)
  if (state?.card !== identity.card || state.workflow.name !== identity.workflow) return undefined
  const workflow = frozenWorkflow(run)
  return settledStatus(workflow, state) === 'complete' ? undefined : { workflow, state }
}

/** The stopped step an automatic retry reopens. */
function failedStep(workflow: Workflow, state: RunStateFile) {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  if (step === undefined) return undefined
  const id = activeId(state, step)
  const saved = state.steps[id]
  return saved?.state === 'failed' ? { id, saved } : undefined
}

/**
 * #918: when the next automatic retry of a transient stop is due, saved in `state.json` the first
 * time so an interrupted wait keeps it. Undefined: nothing to wait for (credits have their own
 * cool-off).
 */
export async function scheduleAutoResume(
  run: RunDirectory,
  workflow: Workflow,
  { stoppedAt, policy, random }: { stoppedAt: number; policy: BackoffPolicy; random: () => number },
): Promise<number | undefined> {
  const state = requireState(run)
  const failed = failedStep(workflow, state)
  if (failed === undefined || failed.saved.reason === ENGINE_CREDITS_EXHAUSTED) return undefined
  const { id, saved } = failed
  if (saved.waitingForRetry) return Date.parse(saved.waitingForRetry.at)
  const retry = (state.autoResumes?.[id] ?? 0) + 1
  const delay = delayOf(saved, retry, policy, { now: stoppedAt, random })
  if (!delay) return undefined
  const at = stoppedAt + delay
  await saveWait(run, id, waitingFor((saved.executions ?? 0) + 1, at))
  return at
}

/** Counts one automatic retry of the stopped step; the stop reason stays on the step record. */
export async function chargeAutoResume(
  run: RunDirectory,
  workflow: Workflow,
  planned: RunStateFile,
): Promise<void> {
  const state = readState(run) ?? planned
  const failed = failedStep(workflow, state)
  if (failed === undefined) return
  const { id } = failed
  await writeState(run, {
    ...state,
    steps: { ...state.steps, [id]: withoutWait(failed.saved) },
    autoResumes: { ...state.autoResumes, [id]: (state.autoResumes?.[id] ?? 0) + 1 },
  })
}
