import { isCreditExhausted, type Diagnosis, type FaultAttempt, type StepFaults } from '../diagnosis'
import { retryDelay, waitingFor, type RetryBackoff } from './backoff'
import { checkLaunch } from './limits'
import { frozenWorkflow, requireState, writeState } from './store'
import type { RunDirectory, RunStateFile, StepLaunch, StepRecord } from './types'

export function legacyBudget(saved: StepRecord, retries: number | undefined): number | undefined {
  if (saved.state !== 'running' || retries === undefined) return undefined
  // Older states only recorded the fault attempts. Count the consecutive faults before
  // the interrupted attempt in this round, up to the configured budget.
  let remaining = retries
  let expected = (saved.executions ?? 1) - 1
  for (const fault of (saved.attempts ?? []).slice().reverse()) {
    if (fault.attempt > expected) continue
    if (remaining === 0 || fault.round !== saved.round || fault.attempt !== expected) break
    remaining--
    expected--
  }
  return remaining
}

/** A finalized attempt has a fault at its launch number. A reserved retry has the next number. */
export function exhaustedFault(saved: StepRecord | undefined, retries: number | undefined) {
  if (saved?.state !== 'running') return undefined
  const fault = saved.attempts?.at(-1)
  if (fault === undefined || fault.attempt !== saved.executions || fault.round !== saved.round)
    return undefined
  return (saved.remainingRetries ?? legacyBudget(saved, retries) ?? 0) === 0 ? fault : undefined
}

export const creditAwareBudget = (fault: Diagnosis, budget: number) =>
  isCreditExhausted(fault) ? 0 : budget

export const reservedRetry = (saved?: StepRecord) =>
  saved?.waitingForRetry !== undefined && saved.waitingForRetry.attempt === saved.executions

export function retryReturn(run: RunDirectory, state: RunStateFile, step: StepLaunch) {
  const route = frozenWorkflow(run).steps.find(item => item.id === step.id)?.return
  if (!route) return { limited: false, charge: {} }
  return {
    limited: (state.returns?.[step.id] ?? 0) >= route.max,
    charge: chargeReturn(run, state, step.id),
  }
}

export function retryFix(state: RunStateFile, step: StepLaunch) {
  const parent = step.id.split('/')[0]
  const loop = state.loops?.[parent ?? '']
  if (step.kind !== 'fix' || !parent || !loop?.validationReturn)
    return { limited: false, charge: {} }
  return {
    limited: (loop.fixLaunches ?? 0) >= loop.max - 1,
    charge: chargeFix(state, step.kind, { id: parent }),
  }
}

export function faultAttempts(
  previous: StepRecord,
  step: StepLaunch,
  diagnosis: Diagnosis,
  attribution: Pick<FaultAttempt, 'origin' | 'factorySpendId'>,
) {
  return [
    ...(previous.attempts ?? []),
    {
      ...diagnosis,
      ...attribution,
      attempt: step.attempt,
      ...(step.round !== undefined && { round: step.round }),
    },
  ]
}

export function retryBudget(
  limited: boolean,
  diagnosis: Diagnosis,
  previous: StepRecord,
  step: StepLaunch,
) {
  return limited ? 0 : creditAwareBudget(diagnosis, previous.remainingRetries ?? step.retries ?? 0)
}

/** Keep process faults before moving on to the next launch or settling the step. */
export async function recordFault(
  run: RunDirectory,
  step: StepLaunch,
  diagnosis: Diagnosis,
  { origin, backoff }: { origin?: FaultAttempt['origin']; backoff?: RetryBackoff | undefined } = {},
): Promise<StepLaunch | undefined> {
  const state = requireState(run)
  const previous = state.steps[step.id]
  if (previous?.state !== 'running' || previous.executions !== step.attempt)
    throw new Error(`cannot record a fault for inactive step ${step.id}`)
  const attempt = step.attempt
  const attempts = faultAttempts(previous, step, diagnosis, {
    origin,
    factorySpendId: run.factorySpendId,
  })
  const route = retryReturn(run, state, step)
  const fix = retryFix(state, step)
  const budget = retryBudget(route.limited || fix.limited, diagnosis, previous, step)
  const { remaining, delay } = spaced(budget, step, { diagnosis, backoff })
  if (remaining > 0) checkLaunch(run.limit)
  const executions = remaining > 0 ? attempt + 1 : attempt
  const remainingRetries = Math.max(remaining - 1, 0)
  await writeState(run, {
    ...state,
    ...(remaining > 0 ? { ...route.charge, ...fix.charge } : {}),
    steps: {
      ...state.steps,
      [step.id]: {
        ...previous,
        executions,
        attempts,
        remainingRetries,
        ...pendingWait(executions, delay, backoff),
      },
    },
  })
  return remaining > 0 ? { ...step, attempt: executions } : undefined
}

/** The text of a fault the retry rules read. */
export const faultText = ({ kind, detail }: Diagnosis) => `${kind}\n${detail}`

export const faultStderr = (diagnosis: Diagnosis) =>
  'stderrTail' in diagnosis ? diagnosis.stderrTail.join('\n') : ''

/** The budget left and the wait before spending it. */
function spaced(
  budget: number,
  { retries }: StepLaunch,
  { diagnosis, backoff }: { diagnosis: Diagnosis; backoff: RetryBackoff | undefined },
) {
  if (budget === 0 || backoff === undefined) return { remaining: budget, delay: 0 }
  const delay = retryDelay(faultText(diagnosis), (retries ?? budget) - budget + 1, backoff.policy, {
    now: backoff.now(),
    random: backoff.random,
    stderr: faultStderr(diagnosis),
  })
  // A provider asking for longer than the cap gets no new attempt.
  return delay === undefined ? { remaining: 0, delay: 0 } : { remaining: budget, delay }
}

const pendingWait = (attempt: number, delay: number, backoff: RetryBackoff | undefined) =>
  backoff && delay ? { waitingForRetry: waitingFor(attempt, backoff.now() + delay) } : {}

export function faultsOf(run: RunDirectory): StepFaults[] {
  return Object.entries(requireState(run).steps).flatMap(([step, { attempts }]) =>
    attempts === undefined ? [] : [{ step, attempts }],
  )
}

export function chargeReturn(
  run: RunDirectory,
  state: RunStateFile,
  id: string,
  loop?: { id: string },
) {
  if (
    loop !== undefined ||
    frozenWorkflow(run).steps.find(step => step.id === id)?.return === undefined
  )
    return {}
  return { returns: { ...state.returns, [id]: (state.returns?.[id] ?? 0) + 1 } }
}

export function chargeFix(state: RunStateFile, kind: string, loop?: { id: string }) {
  if (loop === undefined || kind !== 'fix' || !state.loops?.[loop.id]?.validationReturn) return {}
  return {
    loops: {
      ...state.loops,
      [loop.id]: {
        ...state.loops[loop.id]!,
        fixLaunches: (state.loops[loop.id]?.fixLaunches ?? 0) + 1,
      },
    },
  }
}
