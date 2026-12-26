import { join } from 'node:path'
import { writeAtomic } from './store'
import type { RunDirectory, RunFiles } from './types'

interface PauseHost {
  now(): number
  sleep(ms: number): Promise<void>
  announce(resetAt: number): void
  acquire(dir: string): (() => void) | undefined
}

function readReset(files: RunFiles, path: string): number {
  if (!files.existsSync(path)) return 0
  const time = Number(files.readFileSync(path))
  return Number.isSafeInteger(time) && time > 0 && time <= 8.64e15 ? time : 0
}

/** A quota belongs to all the cards. Only publishing a later reset needs the lock. */
export function createQuotaPause({ files, dir }: RunDirectory, host: PauseHost) {
  const path = join(dir, 'reset-at')
  const saved = () => readReset(files, path)
  let until = 0
  let announced = 0
  let sleeping: Promise<void> | undefined

  async function wait(): Promise<void> {
    for (;;) {
      until = Math.max(until, saved())
      const remaining = until - host.now()
      if (remaining <= 0) return
      if (announced !== until) {
        announced = until
        host.announce(until)
      }
      sleeping ??= host.sleep(Math.min(remaining, 2_147_483_647)).finally(() => {
        sleeping = undefined
      })
      await sleeping
      // Another process may have extended the pause while this one slept.
    }
  }

  async function pause(resetAt: number): Promise<boolean> {
    if (resetAt <= host.now()) return false
    until = Math.max(until, resetAt)
    await files.mkdir(dir, { recursive: true })
    while (until > Math.max(host.now(), saved())) {
      const release = host.acquire(dir)
      if (!release) {
        await host.sleep(25)
        continue
      }
      try {
        if (until > saved()) await writeAtomic(files, path, String(until))
      } finally {
        release()
      }
    }
    await wait()
    return true
  }

  return { wait, pause }
}
