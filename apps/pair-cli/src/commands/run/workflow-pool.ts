import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { createQuotaPause, RunLimitStop, type RunFiles } from '@pair/workflows'
import { isHostQuota } from '@pair/workflows/cli'
import { acquireRunLock } from './run-lock'
import type { RunLimitController } from './run-context'

const quota = new AsyncLocalStorage<ReturnType<typeof createQuotaPause>>()

export const quotaPark = () => quota.getStore()?.parked()
export const quotaWaits = () => quota.getStore()?.waits() || undefined
export const reportQuota = (resetAt: number) => quota.getStore()?.report(resetAt)
export const activeQuotaReset = () => quota.getStore()?.activeReset()

/** A second quota report can push an existing wait over the cap. */
const sleep: Parameters<typeof createQuotaPause>[1]['sleep'] = (ms, signal) => {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

/** The selection, its parallel workers and their children share the same pause. */
export async function withWorkflowQuota<T>(
  {
    files,
    main,
    limits,
  }: { files: RunFiles; main: string; limits: RunLimitController | undefined },
  clock: { now(): number; sleep(ms: number): Promise<void> } | undefined,
  run: () => Promise<T>,
  capMinutes?: number,
) {
  const sleeper = clock?.sleep ?? sleep
  const pause = createQuotaPause(
    { files, dir: join(main, '.pair/working/runs/.quota') },
    {
      now: clock?.now ?? Date.now,
      sleep: async (ms, signal) => {
        const before = limits?.check()
        if (before) throw new RunLimitStop(before)
        await sleeper(Math.min(ms, limits?.remaining() ?? ms), signal)
        const after = limits?.check()
        if (after) throw new RunLimitStop(after)
      },
      announce: time =>
        console.log(
          `  waiting for rate limit reset until ${new Date(time).toTimeString().slice(0, 5)}`,
        ),
      acquire: dir => {
        const lock = acquireRunLock(dir)
        return lock.kind === 'acquired' ? lock.release : undefined
      },
    },
    capMinutes,
  )
  try {
    return await quota.run(pause, run)
  } finally {
    const waits = pause.waits()
    if (waits) console.log(`  Summary: ${waits} rate limit wait${waits === 1 ? '' : 's'}`)
  }
}

export function waitForQuota(): Promise<void> {
  return quota.getStore()?.wait() ?? Promise.resolve()
}

export async function resumeAfterQuota<T>(
  operation: () => Promise<T>,
  reconcile?: (error: unknown) => Promise<T>,
  onQuotaWait?: (ms: number) => void,
): Promise<T> {
  const pause = quota.getStore()
  if (!pause) return operation()
  for (;;) {
    await pause.wait(onQuotaWait)
    try {
      return await operation()
    } catch (error) {
      if (!isHostQuota(error) || !(await pause.pause(error.resetAt, onQuotaWait))) throw error
      if (!error.replaySafe) {
        if (reconcile) return reconcile(error)
        throw error
      }
    }
  }
}

export interface PoolInput<T, Outcome> {
  readonly items: readonly T[]
  readonly limit: number
  readonly worker: (item: T) => Promise<Outcome>
  readonly ready?: (item: T) => boolean
  /** Items not to start before a time; waiting for it holds no slot. */
  readonly delay?: {
    readonly until: (item: T) => number | undefined
    readonly now: () => number
    readonly sleep: (ms: number) => Promise<void>
  }
  /** Conflicting resources cannot be active together; waiting items stay in this finite batch. */
  readonly resources?: (item: T) => readonly string[]
  /** Whether a NOT-yet-started item may still start (false once the driver was signalled). */
  readonly mayStart?: () => boolean
  /** Bound a polling wait by the remainder of the run window. */
  readonly remaining?: () => number
  /** Outcome of an item the pool never started (interrupted before its turn). */
  readonly notStarted: (item: T) => Outcome
  /** Outcome of a worker that threw — isolation: the pool never rejects on one card (AC4). */
  readonly onWorkerError: (item: T, error: unknown) => Outcome
  readonly pendingPoll?: {
    readonly intervalMs: number
    readonly needed: () => boolean
    readonly refresh: () => Promise<void>
  }
  readonly polling?: {
    readonly intervalMs: number
    readonly watches: (result: Outcome) => boolean
    readonly ready: (result: Outcome) => boolean | Promise<boolean>
    readonly keepsAlive?: (result: Outcome) => boolean
    readonly refresh?: (result: Outcome) => Outcome | undefined
  }
}

/** Wake the pool when the earliest delayed item is due. */
function dueWait<T, Outcome>(
  input: PoolInput<T, Outcome>,
  pending: readonly number[],
  now: number,
) {
  const { delay } = input
  if (!delay || !(input.mayStart?.() ?? true)) return []
  const left = pending
    .map(index => (delay.until(input.items[index]!) ?? now) - now)
    .filter(ms => ms > 0)
  return left.length === 0 ? [] : [delay.sleep(Math.min(...left, input.remaining?.() ?? Infinity))]
}

/** At most `limit` workers in flight; results in input order; never rejects. */
function startPoolTask<T, Outcome>(
  input: PoolInput<T, Outcome>,
  index: number,
  state: {
    results: Outcome[]
    active: Map<number, Promise<void>>
    held: Set<string>
  },
): void {
  const item = input.items[index]!
  const resources = [...new Set(input.resources?.(item) ?? [])]
  for (const resource of resources) state.held.add(resource)
  const task = (async () => {
    try {
      await waitForQuota()
      state.results[index] = await input.worker(item)
    } catch (error) {
      state.results[index] = input.onWorkerError(item, error)
    } finally {
      for (const resource of resources) state.held.delete(resource)
      state.active.delete(index)
    }
  })()
  state.active.set(index, task)
}

async function waitForPool<T, Outcome>(
  input: PoolInput<T, Outcome>,
  state: {
    active: Map<number, Promise<void>>
    results: Outcome[]
    pending: number[]
    suspended: number[]
  },
  mayStart: () => boolean,
  due: Promise<void>[],
): Promise<void> {
  const { active, suspended } = state
  const { polling, pendingPoll } = input
  const watchedPending = pendingPoll?.needed() ? pendingPoll : undefined
  const watchedResults = suspended.length > 0 ? polling : undefined
  const watched = watchedPending ?? watchedResults
  if (!watched) {
    await Promise.race([...active.values(), ...due])
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const tick = new Promise<boolean>(done => {
    const interval = watched.intervalMs
    timer = setTimeout(() => done(true), Math.min(interval, input.remaining?.() ?? interval))
  })
  const elapsed = await Promise.race([
    tick,
    ...[...active.values(), ...due].map(task => task.then(() => false)),
  ])
  clearTimeout(timer)
  if (!elapsed || !mayStart()) return
  await watchedPending?.refresh()
  if (watchedResults) await requeueWatched(input, watchedResults, state)
}

async function requeueWatched<T, Outcome>(
  input: PoolInput<T, Outcome>,
  polling: NonNullable<PoolInput<T, Outcome>['polling']>,
  { results, suspended, pending }: { results: Outcome[]; suspended: number[]; pending: number[] },
) {
  for (const index of suspended) {
    try {
      const refreshed = polling.refresh?.(results[index]!)
      if (refreshed !== undefined) {
        results[index] = refreshed
        continue
      }
      if (!(await polling.ready(results[index]!))) continue
    } catch (error) {
      results[index] = input.onWorkerError(input.items[index]!, error)
      continue
    }
    delete results[index]
    pending.push(index)
  }
}

function poolReady<T, Outcome>(
  input: PoolInput<T, Outcome>,
  held: ReadonlySet<string>,
  now: number,
) {
  return (index: number) => {
    const item = input.items[index]!
    const until = input.delay?.until(item)
    return (
      (until === undefined || until <= now) &&
      (input.ready?.(item) ?? true) &&
      (input.resources?.(item) ?? []).every(resource => !held.has(resource))
    )
  }
}

function fillPool<T, Outcome>(
  input: PoolInput<T, Outcome>,
  state: {
    results: Outcome[]
    active: Map<number, Promise<void>>
    held: Set<string>
    pending: number[]
  },
  ready: (index: number) => boolean,
) {
  const { active, pending } = state
  while (active.size < input.limit && pending.length > 0) {
    const position = pending.findIndex(ready)
    if (position < 0) break
    const [index] = pending.splice(position, 1)
    startPoolTask(input, index!, state)
  }
}

function watchedResults<T, Outcome>(input: PoolInput<T, Outcome>, results: Outcome[]) {
  const { polling } = input
  return polling && (input.mayStart?.() ?? true)
    ? results.flatMap((result, index) => (polling.watches(result) ? [index] : []))
    : []
}

function poolMayWait<T, Outcome>(
  input: PoolInput<T, Outcome>,
  results: Outcome[],
  watched: readonly number[],
): boolean {
  const keepsAlive = input.polling?.keepsAlive
  if ((input.mayStart?.() ?? true) && input.pendingPoll?.needed()) return true
  return watched.some(index => keepsAlive?.(results[index]!) ?? true)
}

export async function runPool<T, Outcome>(input: PoolInput<T, Outcome>): Promise<Outcome[]> {
  const results: Outcome[] = new Array(input.items.length)
  const mayStart = input.mayStart ?? (() => true)
  const pending = input.items.map((_, index) => index)
  const active = new Map<number, Promise<void>>()
  const held = new Set<string>()
  const state = { results, active, held }
  for (;;) {
    if (!mayStart()) {
      for (const index of pending.splice(0)) results[index] = input.notStarted(input.items[index]!)
      await Promise.all(active.values())
      break
    }
    // A deadline crossing mid-pass must still leave a timer to wake the pool.
    const now = input.delay ? input.delay.now() : 0
    fillPool(input, { ...state, pending }, poolReady(input, held, now))
    const suspended = watchedResults(input, results)
    const due = dueWait(input, pending, now)
    if (active.size === 0 && !poolMayWait(input, results, suspended) && due.length === 0) {
      for (const index of pending) results[index] = input.notStarted(input.items[index]!)
      break
    }
    await waitForPool(input, { active, results, pending, suspended }, mayStart, due)
  }
  return results
}
