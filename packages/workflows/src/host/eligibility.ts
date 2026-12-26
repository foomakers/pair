import {
  eligibility,
  frozenWorkflow,
  requireState,
  writeState,
  type CardReading,
  type Eligibility,
  type EligibilityRecord,
  type RunDirectory,
  type RunStateFile,
  type StepLaunch,
  type TrackedCard,
} from '../engine'
import { addressedSteps, cardStateOf } from '../grammar'
import { rethrowQuotaPark } from '../diagnosis'
import type { WorkflowHost } from './types'

type Check = NonNullable<WorkflowHost['eligibility']>
type Boundary = {
  readonly at: string
  readonly atStart: boolean
  readonly steps: { step: string; round?: number }[]
  now?: CardReading
}

async function readCard(check: Check, card: string): Promise<CardReading> {
  try {
    return await check.read(card)
  } catch (error) {
    rethrowQuotaPark(error)
    return { error: (error as Error).message }
  }
}

const startsRun = ({ eligibility, steps, fanoutChild }: RunStateFile, launch: StepLaunch) =>
  eligibility === undefined &&
  (Object.values(steps).every(step => !step.executions) ||
    (launch.id === fanoutChild && launch.attempt === 1))

/** An approval wait or an interrupted step launches again inside the same boundary. */
function relaunched({ eligibility }: RunStateFile, { id, round }: StepLaunch): boolean {
  const records = eligibility?.boundaries ?? []
  const at = records.at(-1)?.at
  return records.some(one => one.at === at && one.step === id && one.round === round)
}

/** The reference, closed when a step of this run closed the card: a merge, or one that set it Done. */
function expected(run: RunDirectory, state: RunStateFile): TrackedCard | undefined {
  const reference = state.eligibility?.reference
  const steps = addressedSteps(frozenWorkflow(run))
  // A fan-out child inherits the records of the steps before it, which wrote the parent's card.
  const first = Math.max(
    0,
    steps.findIndex(step => step.id === state.fanoutChild),
  )
  const closed = steps.slice(first).some(step => {
    const saved = state.steps[step.id]
    return (
      (step.kind === 'merge' && saved?.outputs?.['merged'] === true) ||
      (saved?.state === 'ok' && cardStateOf(step)?.state === 'Done')
    )
  })
  return reference && closed ? { ...reference, closed: true } : reference
}

const logins = ({ assignees }: TrackedCard) =>
  JSON.stringify(assignees.map(login => login.toLowerCase()).sort())

/** The run assigned the card: what it wrote replaces the reference assignees. */
async function reassigned(
  check: Check,
  card: string,
  reference: TrackedCard | undefined,
  compared?: CardReading,
): Promise<TrackedCard | undefined> {
  const after = await readCard(check, card)
  if ('error' in after) return undefined
  if (!reference || (compared && !('error' in compared) && logins(after) === logins(compared)))
    return reference
  return { ...reference, assignees: after.assignees }
}

/** An ineligible card suggests parking the run, keeping its worktree. */
const parked = ({ outcome }: Eligibility, worktree: string | undefined) =>
  outcome === 'ineligible' ? { suggested: 'parked' as const, ...(worktree && { worktree }) } : {}

/** The facts later boundaries compare with: a closed card is never taken after the start. */
const referenceOf = (state: RunStateFile, atStart: boolean, read: TrackedCard | undefined) =>
  state.eligibility?.reference ?? (atStart || read?.closed === false ? read : undefined)

const withFacts = (
  state: RunStateFile,
  reference: TrackedCard | undefined,
  records: readonly EligibilityRecord[] = [],
): RunStateFile => ({
  ...state,
  eligibility: {
    ...(reference && { reference }),
    boundaries: [...(state.eligibility?.boundaries ?? []), ...records],
  },
})

/** A step assigned the card when it launched again: no boundary, only new reference assignees. */
async function refresh(check: Check, run: RunDirectory): Promise<void> {
  const state = requireState(run)
  const saved = state.eligibility?.reference
  if (!saved) return
  await writeState(run, withFacts(state, await reassigned(check, state.card, saved)))
}

async function save(
  check: Check,
  run: RunDirectory,
  { at, atStart, steps, now: seen }: Boundary,
  assigned: boolean,
): Promise<void> {
  const state = requireState(run)
  const now = seen ?? (await readCard(check, state.card))
  const read = 'error' in now ? undefined : now
  const outcome = eligibility(atStart ? read : expected(run, state), now)
  let reference = referenceOf(state, atStart, read)
  if (assigned && !atStart) reference = await reassigned(check, state.card, reference, now)
  const found = { at, ...outcome, ...parked(outcome, check.worktree) }
  const records = steps.map(step => ({ ...step, ...found }))
  await writeState(run, withFacts(state, reference, records))
}

/** The boundary of one `next`: the steps launched together share one tracker read. */
export function stepBoundary(host: WorkflowHost, run: RunDirectory) {
  const check = host.eligibility
  let boundary: Boundary | undefined
  let assigned = false
  return {
    async reach(launch: StepLaunch): Promise<void> {
      if (!check || launch.each?.cards.length === 0) return
      const state = requireState(run)
      if (relaunched(state, launch)) return
      boundary ??= {
        at: new Date().toISOString(),
        atStart: startsRun(state, launch),
        steps: [],
      }
      const { id, round } = launch
      boundary.steps.push({ step: id, ...(round !== undefined && { round }) })
      // At the start the card is read after `next`, past the run's own assignment.
      if (!boundary.atStart) boundary.now ??= await readCard(check, state.card)
    },
    assigned(): void {
      assigned = true
    },
    /** After `next`, which rewrites the state it launched from. A run held at its start saves nothing. */
    async save(held: boolean): Promise<void> {
      if (!check) return
      if (!boundary) {
        if (assigned) await refresh(check, run)
      } else if (!(held && boundary.atStart)) await save(check, run, boundary, assigned)
    },
  }
}
