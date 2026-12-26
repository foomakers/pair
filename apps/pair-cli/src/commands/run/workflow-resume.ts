import { join } from 'path'
import {
  autoResume,
  chargeAutoResume,
  scheduleAutoResume,
  STATE_FILE,
  unfinishedRun,
  type ResumeVerdict,
  type RetryBackoff,
} from '@pair/workflows'
import type { SelectionRun, WorkflowCard } from './workflow-selection'

const RESUME_ORDER = ['Review', 'In Progress', 'Ready', 'Draft']

type Outcome = { id: string; outcome: 'skipped' | 'waiting' | 'parked'; reason: string }
export type Resumed = {
  outcome?: Outcome
  rank?: number
  /** #918: when the card may start; saved in its `state.json`. */
  schedule?: () => Promise<number | undefined>
  /** Called when the card starts, after its wait: an interrupted wait spends nothing. */
  charge?: () => Promise<void>
}

const HELD: Record<Exclude<ResumeVerdict, 'resume'>, Omit<Outcome, 'id'>> = {
  'cool-off': { outcome: 'waiting', reason: 'engine credits cool-off' },
  stay: { outcome: 'parked', reason: 'stopped — needs a person' },
}

/** #830: an unfinished run resumes whatever the card's status; the policy by stop reason decides how. */
export function resumedRun(
  request: { noResume?: boolean; moreRounds?: number },
  card: WorkflowCard,
  run: SelectionRun | undefined,
  backoff: RetryBackoff,
): Resumed | undefined {
  if (run === undefined || card.closed || card.error !== undefined) return undefined
  const unfinished = unfinishedRun(run, { card: card.id, workflow: run.workflow })
  if (unfinished === undefined) return undefined
  const { id } = card
  if (request.noResume)
    return { outcome: { id, outcome: 'skipped', reason: 'unfinished run — --no-resume' } }
  const { workflow, state } = unfinished
  const stoppedAt = run.files.statSync?.(join(run.dir, STATE_FILE)).mtimeMs ?? 0
  const verdict = verdictOf(request, unfinished, { stoppedAt, backoff })
  if (verdict !== 'resume') return { outcome: { id, ...HELD[verdict] } }
  return {
    rank: rankOf(card),
    ...(request.moreRounds === undefined && {
      schedule: scheduleOf(run, workflow, { stoppedAt, backoff }),
    }),
    charge: () => chargeAutoResume(run, workflow, state),
  }
}

function rankOf({ status }: WorkflowCard) {
  const rank = RESUME_ORDER.indexOf(status ?? '')
  return rank < 0 ? RESUME_ORDER.length : rank
}

const scheduleOf =
  (
    run: SelectionRun,
    workflow: NonNullable<ReturnType<typeof unfinishedRun>>['workflow'],
    { stoppedAt, backoff: { policy, random } }: { stoppedAt: number; backoff: RetryBackoff },
  ) =>
  () =>
    scheduleAutoResume(run, workflow, { stoppedAt, policy, random })

function verdictOf(
  { moreRounds }: { moreRounds?: number },
  { workflow, state }: NonNullable<ReturnType<typeof unfinishedRun>>,
  { stoppedAt, backoff }: { stoppedAt: number; backoff: RetryBackoff },
): ResumeVerdict {
  // `--more-rounds` is a person's explicit grant to the parked loop.
  if (moreRounds !== undefined) return 'resume'
  return autoResume(workflow, state, { stoppedAt, now: backoff.now(), policy: backoff.policy })
}

/** Resumed runs first (Review, In Progress, Ready, Draft), then new cards. */
export function resumeFirst<T extends { selected: readonly WorkflowCard[] }>(
  candidates: T,
  resumed: ReadonlyMap<string, Resumed>,
): T {
  const rank = (card: WorkflowCard) => resumed.get(card.id)?.rank ?? RESUME_ORDER.length + 1
  return { ...candidates, selected: [...candidates.selected].sort((a, b) => rank(a) - rank(b)) }
}

/** #918: when each resumed card may start. */
export async function resumeTimes(
  resumed: ReadonlyMap<string, Resumed>,
): Promise<ReadonlyMap<string, number>> {
  const times = new Map<string, number>()
  for (const [id, live] of resumed) {
    const at = await live.schedule?.()
    if (at !== undefined) times.set(id, at)
  }
  return times
}
