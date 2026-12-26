import { requireState, writeState } from './store'
import type { RunDirectory, StepRecord } from './types'

/** #918: how long a new attempt waits after a transient error. */
export interface BackoffPolicy {
  readonly baseMs: number
  readonly factor: number
  readonly capMs: number
  /** Fraction of the delay added at random, 0..1. */
  readonly jitter: number
}

export const DEFAULT_BACKOFF: BackoffPolicy = {
  baseMs: 5_000,
  factor: 2,
  capMs: 5 * 60_000,
  jitter: 0.1,
}

/** What a host that waits between attempts provides. */
export interface RetryBackoff {
  readonly policy: BackoffPolicy
  now(): number
  sleep(ms: number): Promise<void>
  random(): number
}

/** Stop reasons worth retrying unattended; anything else needs a person. */
export const TRANSIENT =
  /fact-unreadable|card-not-found|result-not-confirmed|invalid-result|no-result|timed out|timeout|ETIMEDOUT/i

const RETRY_AFTER = /retry-after["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?\b|[A-Z][a-z]{2}, [^"'\n]+?GMT)/i

function retryAfterMs(text: string, now: number): number | undefined {
  const value = RETRY_AFTER.exec(text)?.[1]
  if (value === undefined) return undefined
  const ms = /^\d/.test(value) ? Number(value) * 1000 : Date.parse(value) - now
  return Number.isNaN(ms) ? undefined : Math.max(ms, 0)
}

/** `stderr` is read for the provider's `Retry-After` only: its wording proves nothing. */
export const isTransient = (text: string, stderr = ''): boolean =>
  TRANSIENT.test(text) || RETRY_AFTER.test(`${text}\n${stderr}`)

/**
 * The wait before retry number `retry` (1 the first) of the stop `text` describes: 0 when the
 * reason is not transient, `undefined` when the provider asks for longer than the cap (#922).
 */
export function retryDelay(
  text: string,
  retry: number,
  { baseMs, factor, capMs, jitter }: BackoffPolicy,
  { now, random, stderr = '' }: { now: number; random: () => number; stderr?: string },
): number | undefined {
  const hint = retryAfterMs(`${text}\n${stderr}`, now)
  if (hint !== undefined && hint > capMs) return undefined
  if (!isTransient(text, stderr)) return 0
  const grown = baseMs * factor ** (retry - 1) * (1 + jitter * random())
  return Math.max(Math.round(Math.min(grown, capMs)), hint ?? 0)
}

export const waitingFor = (attempt: number, at: number) => ({
  attempt,
  at: new Date(at).toISOString(),
})

export function withoutWait(record: StepRecord): StepRecord {
  const saved: { -readonly [K in keyof StepRecord]: StepRecord[K] } = { ...record }
  delete saved.waitingForRetry
  return saved
}

export async function saveWait(
  run: RunDirectory,
  id: string,
  waitingForRetry: StepRecord['waitingForRetry'],
): Promise<void> {
  const state = requireState(run)
  if (!waitingForRetry && !state.steps[id]?.waitingForRetry) return
  const saved = withoutWait(state.steps[id]!)
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      [id]: { ...saved, ...(waitingForRetry && { waitingForRetry }) },
    },
  })
}
