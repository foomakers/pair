import { join } from 'node:path'
import { QuotaParkedError } from '../diagnosis'
import { writeAtomic } from './store'
import type { RunDirectory, RunFiles } from './types'

const RESET_POLL_MS = 5_000

interface SleepSignal {
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

interface PauseHost {
  now(): number
  sleep(ms: number, signal?: SleepSignal): Promise<void>
  announce(resetAt: number): void
  acquire(dir: string): (() => void) | undefined
}

function readReset(files: RunFiles, path: string): number {
  if (!files.existsSync(path)) return 0
  const time = Number(files.readFileSync(path))
  return Number.isSafeInteger(time) && time > 0 && time <= 8.64e15 ? time : 0
}

/** Only publishing a later reset needs the lock. */
async function publish({ files, dir }: RunDirectory, host: PauseHost, path: string, until: number) {
  if (until <= host.now()) return false
  await files.mkdir(dir, { recursive: true })
  while (until > Math.max(host.now(), readReset(files, path))) {
    const release = host.acquire(dir)
    if (!release) {
      await host.sleep(25)
      continue
    }
    try {
      if (until > readReset(files, path)) await writeAtomic(files, path, String(until))
    } finally {
      release()
    }
  }
  return true
}

function sharedReset(run: RunDirectory, host: PauseHost) {
  const path = join(run.dir, 'reset-at')
  let until = 0

  function readUntil(): number {
    until = Math.max(until, readReset(run.files, path))
    return until
  }

  return {
    readUntil,
    report: (resetAt: number) => publish(run, host, path, resetAt),
    activeReset(): number | undefined {
      const resetAt = readUntil()
      return resetAt > host.now() ? resetAt : undefined
    },
  }
}

function sharedTimer(host: PauseHost) {
  let sleeping: Promise<void> | undefined
  let timer: AbortController | undefined
  function sleep(ms: number) {
    if (sleeping) return sleeping
    timer = new AbortController()
    sleeping = host.sleep(Math.min(ms, RESET_POLL_MS), timer.signal).finally(() => {
      sleeping = undefined
      timer = undefined
    })
    return sleeping
  }
  return {
    cancel: () => timer?.abort(),
    async wait(ms: number, onWait?: (ms: number) => void) {
      const started = host.now()
      try {
        await sleep(ms)
      } finally {
        onWait?.(Math.max(0, host.now() - started))
      }
    },
  }
}

/** A quota belongs to all the cards. */
export function createQuotaPause(run: RunDirectory, host: PauseHost, capMinutes = 70) {
  const { readUntil, report, activeReset } = sharedReset(run, host)
  const timer = sharedTimer(host)
  let announced = 0
  let waits = 0
  let since: number | undefined
  let parked: QuotaParkedError | undefined

  async function wait(onWait?: (ms: number) => void): Promise<void> {
    for (;;) {
      const until = readUntil()
      const now = host.now()
      const remaining = until - now
      if (remaining <= 0) {
        since = undefined
        parked = undefined
        return
      }
      // Extending a shared pause neither starts another wait nor renews its budget.
      if (until - (since ?? now) > capMinutes * 60_000)
        parked = new QuotaParkedError(until, capMinutes)
      if (parked) {
        timer.cancel()
        throw parked
      }
      if (since === undefined) {
        since = now
        waits++
      }
      if (announced !== until) {
        announced = until
        host.announce(until)
      }
      await timer.wait(remaining, onWait)
    }
  }

  async function pause(resetAt: number, onWait?: (ms: number) => void): Promise<boolean> {
    if (!(await report(resetAt))) return false
    await wait(onWait)
    return true
  }

  return { wait, pause, report, activeReset, waits: () => waits, parked: () => parked }
}
