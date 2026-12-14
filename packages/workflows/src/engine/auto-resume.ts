import { ENGINE_CREDITS_EXHAUSTED } from '../diagnosis'
import type { Step, Workflow } from '../grammar'
import { loopChild, stepSettled, stoppedApproval } from './settle'
import { settledStatus, stoppedLoop } from './status'
import { frozenWorkflow, readState, writeState } from './store'
import type { RunDirectory, RunStateFile, StepRecord } from './types'

/** #830: automatic resumes of one step after a transient stop. */
export const AUTO_RESUME_RETRIES = 2
/** #830 A1: fixed cool-off before an `engine-credits-exhausted` step is retried. */
export const CREDITS_COOL_OFF_MS = 30 * 60_000

export type ResumeVerdict = 'resume' | 'cool-off' | 'stay'

/** Stop reasons worth retrying unattended; anything else needs a person. */
const TRANSIENT =
  /fact-unreadable|card-not-found|result-not-confirmed|invalid-result|no-result|timed out|timeout|ETIMEDOUT/i

/**
 * Whether an unattended resume may reopen an unfinished run. The policy lives here, by stop reason,
 * never in YAML. `stoppedAt` is when the run last stopped (ms), for the credits cool-off.
 */
export function autoResume(
  workflow: Workflow,
  state: RunStateFile,
  { stoppedAt, now }: { stoppedAt: number; now: number },
): ResumeVerdict {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  if (step === undefined || stoppedLoop(workflow, state) !== undefined) return 'stay'
  // An approval re-reads its answers and parks again when none came: resuming it takes no action.
  if (stoppedApproval(workflow, state) !== undefined) return 'resume'
  return stoppedStep(state, step, { stoppedAt, now })
}

function stoppedStep(
  state: RunStateFile,
  step: Step,
  { stoppedAt, now }: { stoppedAt: number; now: number },
): ResumeVerdict {
  const id = activeId(state, step)
  const saved = state.steps[id]
  // Never launched, or left running by a crash: interrupted, not stopped.
  if (saved === undefined || saved.state === 'pending' || saved.state === 'running') return 'resume'
  if (saved.reason === ENGINE_CREDITS_EXHAUSTED)
    return now - stoppedAt >= CREDITS_COOL_OFF_MS ? 'resume' : 'cool-off'
  return transient(saved) && (state.autoResumes?.[id] ?? 0) < AUTO_RESUME_RETRIES
    ? 'resume'
    : 'stay'
}

const transient = (saved: StepRecord) =>
  saved.state === 'failed' && TRANSIENT.test(`${saved.reason ?? ''} ${saved.detail ?? ''}`)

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

/** Counts one automatic retry of the stopped step; the stop reason stays on the step record. */
export async function chargeAutoResume(
  run: RunDirectory,
  workflow: Workflow,
  state: RunStateFile,
): Promise<void> {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  if (step === undefined) return
  const id = activeId(state, step)
  if (state.steps[id]?.state !== 'failed') return
  await writeState(run, {
    ...state,
    autoResumes: { ...state.autoResumes, [id]: (state.autoResumes?.[id] ?? 0) + 1 },
  })
}
