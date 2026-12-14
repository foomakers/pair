import { join } from 'path'
import {
  autoResume,
  chargeAutoResume,
  STATE_FILE,
  unfinishedRun,
  type ResumeVerdict,
} from '@pair/workflows'
import type { SelectionRun, WorkflowCard } from './workflow-selection'

const RESUME_ORDER = ['Review', 'In Progress', 'Ready', 'Draft']

type Outcome = { id: string; outcome: 'skipped' | 'waiting' | 'parked'; reason: string }
export type Resumed = { outcome?: Outcome; rank?: number; charge?: () => Promise<void> }

const HELD: Record<Exclude<ResumeVerdict, 'resume'>, Omit<Outcome, 'id'>> = {
  'cool-off': { outcome: 'waiting', reason: 'engine credits cool-off' },
  stay: { outcome: 'parked', reason: 'stopped — needs a person' },
}

/** #830: an unfinished run resumes whatever the card's status; the policy by stop reason decides how. */
export function resumedRun(
  request: { noResume?: boolean; moreRounds?: number },
  card: WorkflowCard,
  run: SelectionRun | undefined,
): Resumed | undefined {
  if (run === undefined || card.closed || card.error !== undefined) return undefined
  const unfinished = unfinishedRun(run, { card: card.id, workflow: run.workflow })
  if (unfinished === undefined) return undefined
  const { id } = card
  if (request.noResume)
    return { outcome: { id, outcome: 'skipped', reason: 'unfinished run — --no-resume' } }
  const { workflow, state } = unfinished
  const verdict = verdictOf(request, run, unfinished)
  if (verdict !== 'resume') return { outcome: { id, ...HELD[verdict] } }
  const rank = RESUME_ORDER.indexOf(card.status ?? '')
  return {
    rank: rank < 0 ? RESUME_ORDER.length : rank,
    charge: () => chargeAutoResume(run, workflow, state),
  }
}

function verdictOf(
  { moreRounds }: { moreRounds?: number },
  run: SelectionRun,
  { workflow, state }: NonNullable<ReturnType<typeof unfinishedRun>>,
): ResumeVerdict {
  // `--more-rounds` is a person's explicit grant to the parked loop.
  if (moreRounds !== undefined) return 'resume'
  const stoppedAt = run.files.statSync?.(join(run.dir, STATE_FILE)).mtimeMs ?? 0
  return autoResume(workflow, state, { stoppedAt, now: Date.now() })
}

/** Resumed runs first (Review, In Progress, Ready, Draft), then new cards; charges the retry budget unless dry. */
export async function resumeFirst<T extends { selected: readonly WorkflowCard[] }>(
  candidates: T,
  resumed: ReadonlyMap<string, Resumed>,
  dryRun: boolean,
): Promise<T> {
  if (!dryRun) await Promise.all([...resumed.values()].map(live => live.charge?.()))
  const rank = (card: WorkflowCard) => resumed.get(card.id)?.rank ?? RESUME_ORDER.length + 1
  return { ...candidates, selected: [...candidates.selected].sort((a, b) => rank(a) - rank(b)) }
}
