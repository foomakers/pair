/** What a watching supervisor is told: step lifecycle, outcomes in `supervisor.on`, host facts. */
export interface WatchEvent {
  readonly event: string
  readonly step?: string
  readonly status?: string
  readonly [key: string]: unknown
}

/** Ordered, unbounded queue: a slow consumer never loses an event. `next()` long-polls. */
export function createEventQueue() {
  const items: WatchEvent[] = []
  const waiting: ((event: WatchEvent | undefined) => void)[] = []
  let closed = false
  return {
    push(event: WatchEvent) {
      if (closed) return
      const waiter = waiting.shift()
      if (waiter) waiter(event)
      else items.push(event)
    },
    next(): Promise<WatchEvent | undefined> {
      const queued = items.shift()
      if (queued) return Promise.resolve(queued)
      if (closed) return Promise.resolve(undefined)
      return new Promise(resolve => waiting.push(resolve))
    },
    /** Release pending `next()` waiters of a session that ended, so the next push is not lost on them. */
    cancelWaiting() {
      for (const waiter of waiting.splice(0)) waiter(undefined)
    },
    close() {
      closed = true
      for (const waiter of waiting.splice(0)) waiter(undefined)
    },
  }
}
