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

/** The time left before the earliest pending item that is not due yet. */
function nextDue<T, Outcome>(input: PoolInput<T, Outcome>, pending: readonly number[]) {
  const { delay } = input
  if (!delay || !(input.mayStart?.() ?? true)) return undefined
  const now = delay.now()
  const left = pending
    .map(index => (delay.until(input.items[index]!) ?? now) - now)
    .filter(ms => ms > 0)
  return left.length === 0 ? undefined : Math.min(...left)
}

function dueWait<T, Outcome>(input: PoolInput<T, Outcome>, pending: readonly number[]) {
  const left = nextDue(input, pending)
  return left === undefined ? [] : [input.delay!.sleep(left)]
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
      state.results[index] = await Promise.resolve().then(() => input.worker(item))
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
): Promise<void> {
  const { active, suspended } = state
  const { polling, pendingPoll } = input
  const watchedPending = pendingPoll?.needed() ? pendingPoll : undefined
  const watchedResults = suspended.length > 0 ? polling : undefined
  const due = dueWait(input, state.pending)
  if (!watchedPending && !watchedResults) {
    await Promise.race([...active.values(), ...due])
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const tick = new Promise<boolean>(done => {
    timer = setTimeout(() => done(true), (watchedPending ?? watchedResults)!.intervalMs)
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

function poolReady<T, Outcome>(input: PoolInput<T, Outcome>, held: ReadonlySet<string>) {
  return (index: number) => {
    const item = input.items[index]!
    const until = input.delay?.until(item)
    return (
      (until === undefined || until <= input.delay!.now()) &&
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
  const ready = poolReady(input, held)
  for (;;) {
    if (!mayStart()) {
      for (const index of pending.splice(0)) results[index] = input.notStarted(input.items[index]!)
    }
    fillPool(input, { ...state, pending }, ready)
    const suspended = watchedResults(input, results)
    if (
      active.size === 0 &&
      !poolMayWait(input, results, suspended) &&
      nextDue(input, pending) === undefined
    ) {
      for (const index of pending) results[index] = input.notStarted(input.items[index]!)
      break
    }
    await waitForPool(input, { active, results, pending, suspended }, mayStart)
  }
  return results
}
