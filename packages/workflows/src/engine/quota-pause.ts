import { join } from 'node:path'
import { QuotaParkedError } from '../diagnosis'
import { writeAtomic } from './store'
import type { RunDirectory, RunFiles } from './types'

const RESET_POLL_MS = 5_000

interface SleepSignal {
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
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
}

function sharedTimer(host: PauseHost) {
  let sleeping: Promise<void> | undefined
  let timer: AbortController | undefined
  return {
    cancel: () => timer?.abort(),
    sleep(ms: number) {
      if (sleeping) return sleeping
      timer = new AbortController()
      sleeping = host.sleep(Math.min(ms, RESET_POLL_MS), timer.signal).finally(() => {
        sleeping = undefined
        timer = undefined
      })
      return sleeping
    },
  }
}

/** A quota belongs to all the cards. */
export function createQuotaPause(run: RunDirectory, host: PauseHost, capMinutes = 70) {
  const path = join(run.dir, 'reset-at')
  const timer = sharedTimer(host)
  let until = 0
  let announced = 0
  let waits = 0
  let since: number | undefined
  let parked: QuotaParkedError | undefined

  async function wait(onWait?: (ms: number) => void): Promise<void> {
    for (;;) {
      until = Math.max(until, readReset(run.files, path))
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
      try {
        await timer.sleep(remaining)
      } finally {
        onWait?.(Math.max(0, host.now() - now))
      }
      // Another process may have extended the pause while this one slept.
    }
  }

  async function report(resetAt: number): Promise<boolean> {
    if (resetAt <= host.now()) return false
    until = Math.max(until, resetAt)
    await publish(run, host, path, until)
    return true
  }

  async function pause(resetAt: number, onWait?: (ms: number) => void): Promise<boolean> {
    if (!(await report(resetAt))) return false
    await wait(onWait)
    return true
  }

  return { wait, pause, report, waits: () => waits, parked: () => parked }
}
