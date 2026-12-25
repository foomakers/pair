/**
 * The run-event model (US-573 T-2) — ONE typed source the console, the audit and `--json` consume.
 *
 * The workflows (`pair-loop.js`, `pair-implement-batch.js`) announce each event as one line
 * `PAIR_EVENT {json}` in their log. The driver does not know where an engine puts a workflow's log
 * (a tool result, an assistant message, a command's output), so the lines are looked for in every
 * string of a decoded stream event — engine-agnostic, bounded depth, exactly like the continue-token.
 * Stream content is untrusted: a body that does not validate is counted by the caller, never acted on.
 */

import type { Eligibility, RunProgress } from '@pair/workflows'

export const RUN_EVENT_NAMES = [
  'loop-start',
  'iteration',
  'card-start',
  'stage',
  'card-end',
  'loop-end',
] as const

export type RunEventName = (typeof RUN_EVENT_NAMES)[number]

/** The card's eligibility at the boundary that started a stage. */
export type RunEligibility = Eligibility & {
  readonly at: string
  readonly suggested?: 'parked'
  readonly worktree?: string
  /** `ineligible` in a batch: the other selected runs that carry on. */
  readonly continues?: readonly string[]
}

export interface RunEvent {
  readonly event: RunEventName
  /** Card id as a string, verbatim — a Linear/Filesystem id renders unchanged. */
  readonly card?: string
  readonly title?: string
  /** `prepare` | `implement` | `review` | `fix N/max` | `merge`. */
  readonly stage?: string
  readonly pr?: number
  /** Terminal status on `card-end` / `loop-end` (`loop-end`: `completed` | `halted` | `interrupted`). */
  readonly status?: string
  readonly reason?: string
  /** `stage`: plain-words context for the stage it is in (`writing tests · try 2`, `coding · <task>`). */
  readonly detail?: string
  readonly iteration?: number
  /** `loop-end`: eligible cards the run left undriven, when the workflow knows it. */
  readonly eligibleLeft?: number
  readonly progress?: RunProgress
  readonly eligibility?: RunEligibility
  /** Every other field the line carried — kept for the audit, never interpreted. */
  readonly extra?: Readonly<Record<string, unknown>>
}

/** Set by the `--parallel` pool on each child `run --card`: the child then prints its stage events. */
export const RUN_EVENTS_ENV = 'PAIR_RUN_EVENTS'

/** The one-line wire form of an event — what the workflows print and a child process relays. */
export const runEventLine = (event: Readonly<Record<string, unknown>>): string =>
  `PAIR_EVENT ${JSON.stringify(event)}`

const MARKER = /^[ \t]*PAIR_EVENT[ \t]+(.+?)[ \t]*$/gm
const MAX_DEPTH = 6
const STRING_FIELDS = ['title', 'stage', 'status', 'reason', 'detail'] as const
const KNOWN = new Set([
  'event',
  'card',
  'pr',
  'iteration',
  'eligibleLeft',
  'progress',
  'eligibility',
  ...STRING_FIELDS,
])

const isCount = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseLoopProgress(value: unknown): RunProgress['loops'][number] | undefined {
  if (!isRecord(value)) return undefined
  const { step, round, max } = value
  if (
    typeof step !== 'string' ||
    step === '' ||
    !isCount(round) ||
    !isCount(max) ||
    round === 0 ||
    round > max
  )
    return undefined
  return { step, round, max }
}

function parseProgress(value: unknown): RunProgress | undefined {
  if (!isRecord(value)) return undefined
  const { done, total, loops } = value
  if (!isCount(done) || !isCount(total) || done > total || !Array.isArray(loops)) return undefined
  const parsed = loops.map(parseLoopProgress)
  return parsed.every(loop => loop !== undefined) ? { done, total, loops: parsed } : undefined
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isTexts = (value: unknown): boolean => Array.isArray(value) && value.every(isText)
const optional = (value: unknown, valid: (value: unknown) => boolean) =>
  value === undefined || valid(value)

function parseIneligible(found: Record<string, unknown>): Record<string, unknown> | undefined {
  const { fact, from, to, suggested, worktree, continues } = found
  const known = fact === 'closed' || (fact === 'assignee' && isTexts(from) && isTexts(to))
  if (
    !known ||
    !optional(suggested, value => value === 'parked') ||
    !optional(worktree, isText) ||
    !optional(continues, isTexts)
  )
    return undefined
  return {
    fact,
    ...(fact === 'assignee' && { from, to }),
    ...pick(found, ['suggested', 'worktree', 'continues'], value => value !== undefined),
  }
}

function outcomeFields(found: Record<string, unknown>): Record<string, unknown> | undefined {
  const { outcome, error } = found
  if (outcome === 'eligible') return {}
  if (outcome === 'unknown') return isText(error) ? { error } : undefined
  return outcome === 'ineligible' ? parseIneligible(found) : undefined
}

/** A card eligibility from an event line or a saved record — only its listed fields. */
export function parseEligibility(value: unknown): RunEligibility | undefined {
  if (!isRecord(value)) return undefined
  const { outcome, at } = value
  const fields = outcomeFields(value)
  if (fields === undefined || !isText(at) || Number.isNaN(Date.parse(at))) return undefined
  return { outcome, at, ...fields } as RunEligibility
}

/** One `PAIR_EVENT` body → a typed event, or `undefined` when it does not validate. */
function objectOf(body: string): Record<string, unknown> | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(body)
  } catch {
    return undefined
  }
  return isRecord(raw) ? raw : undefined
}

export function parseRunEvent(body: string): RunEvent | undefined {
  const found = objectOf(body)
  if (found === undefined) return undefined
  if (!(RUN_EVENT_NAMES as readonly unknown[]).includes(found['event'])) return undefined
  const card = found['card']
  if (card !== undefined && typeof card !== 'string' && typeof card !== 'number') return undefined
  const progress = parseProgress(found['progress'])
  const eligibility = parseEligibility(found['eligibility'])
  const extra = Object.fromEntries(Object.entries(found).filter(([key]) => !KNOWN.has(key)))
  return {
    event: found['event'] as RunEventName,
    ...(card !== undefined && { card: String(card) }),
    ...pick(found, STRING_FIELDS, value => typeof value === 'string'),
    ...pick(found, ['pr'], value => isCount(value) && value > 0),
    ...pick(found, ['iteration', 'eligibleLeft'], isCount),
    ...(progress !== undefined && { progress }),
    ...(eligibility !== undefined && { eligibility }),
    ...(Object.keys(extra).length > 0 && { extra }),
  }
}

/** The `keys` of `found` whose value passes `valid` — an invalid optional field is dropped, never coerced. */
function pick(
  found: Record<string, unknown>,
  keys: readonly string[],
  valid: (value: unknown) => boolean,
): Record<string, unknown> {
  return Object.fromEntries(keys.filter(key => valid(found[key])).map(key => [key, found[key]]))
}

/** The `PAIR_EVENT` bodies of ONE decoded stream event, one run per string that carries any, in order. */
export function eventBodyRuns(payload: unknown, depth = 0): string[][] {
  if (depth > MAX_DEPTH) return []
  if (typeof payload === 'string') {
    const bodies = [...payload.matchAll(MARKER)].map(m => m[1]!)
    return bodies.length > 0 ? [bodies] : []
  }
  if (typeof payload === 'object' && payload !== null) {
    const values = Array.isArray(payload) ? payload : Object.values(payload)
    return values.flatMap(value => eventBodyRuns(value, depth + 1))
  }
  return []
}

/** Every `PAIR_EVENT` body carried by ONE decoded stream event, in order. */
export const eventBodies = (payload: unknown): string[] => eventBodyRuns(payload).flat()

/** The cycle step as the live line names it: implement → review → fix N/max (rounds ≥ 1). */
export function stageLabel(next: { step: string; round?: number }, maxFixRounds: unknown): string {
  if (next.step === 'verify') return 'review'
  if (next.step === 'implement' || !(Number(next.round) >= 1)) return 'implement'
  return `fix ${next.round}/${Number.isInteger(maxFixRounds) ? String(maxFixRounds) : '?'}`
}

/**
 * r0-3 (recorded live, claude 2.x): a background Workflow's `log()` never reaches `claude -p`
 * stream-json, so its `PAIR_EVENT` lines are mute there. Its agents' labels do stream, live, in
 * `system/task_progress.workflow_progress` — `pair-implement-batch` names each stage agent
 * `<step>:#<card> <tag>…` (`implement:#573`, `verify:#573 r1`, `green:#573 r1-g1`), and its
 * prepare-phase agent `prepare:phase #<card>`. Every progress event repeats the whole list, so an
 * agent is mapped once (keyed by `agentId`); a card's first agent opens it. The stage is the
 * workflow's own `stageLabel`: a round-tagged `r<n>-g…` contract/fix agent is `fix n/<max>`.
 */
const STEPS = new Set(['prepare', 'validate', 'implement', 'verify', 'green', 'merge'])
const STAGE_LABEL = /^([a-z]+):(phase\s+)?#([A-Za-z0-9._-]+)(?:\s+(\S+))?/
const ROUND_TAG = /^r(\d+)-g/

/** The `workflow_progress` list of a claude `task_progress` event, or `[]` for any other event. */
function progressEntries(payload: unknown): ReadonlyArray<Record<string, unknown> | null> {
  if (typeof payload !== 'object' || payload === null) return []
  const p = payload as Record<string, unknown>
  if (p['type'] !== 'system' || p['subtype'] !== 'task_progress') return []
  return Array.isArray(p['workflow_progress']) ? (p['workflow_progress'] as []) : []
}

/** The stage an agent label names, as `stageLabel` renders it — `prepare:phase` is the prepare phase. */
function stageOfLabel(match: RegExpExecArray, maxFixRounds: number | undefined): string {
  const [, step, phase, , tag] = match as unknown as [string, string, string?, string?, string?]
  if (step === 'merge') return 'merge'
  if (phase !== undefined && step === 'prepare') return 'prepare'
  const round = ROUND_TAG.exec(tag ?? '')?.[1]
  return stageLabel({ step, ...(round !== undefined && { round: Number(round) }) }, maxFixRounds)
}

/** An agent entry's `{ card, stage }` from its label, or `undefined` when the label names no stage. */
function stageOfAgent(
  entry: Record<string, unknown> | null,
  maxFixRounds: number | undefined,
): { card: string; stage: string } | undefined {
  if (entry?.['type'] !== 'workflow_agent' || typeof entry['label'] !== 'string') return undefined
  const match = STAGE_LABEL.exec(entry['label'])
  if (!match || !STEPS.has(match[1]!)) return undefined
  return { card: match[3]!, stage: stageOfLabel(match, maxFixRounds) }
}

export function progressRunEvents(
  payload: unknown,
  seen: Set<string>,
  maxFixRounds?: number,
): RunEvent[] {
  const events: RunEvent[] = []
  for (const entry of progressEntries(payload)) {
    const key = `agent:${String(entry?.['agentId'] ?? entry?.['index'])}`
    const found = stageOfAgent(entry, maxFixRounds)
    if (found === undefined || seen.has(key)) continue
    seen.add(key)
    if (!seen.has(`card:${found.card}`)) {
      seen.add(`card:${found.card}`)
      events.push({ event: 'card-start', card: found.card })
    }
    events.push({ event: 'stage', card: found.card, stage: found.stage })
  }
  return events
}
