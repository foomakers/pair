import { fork } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import {
  factoryLineKey,
  factoryScheduleDecision,
  readFactoryRecord,
  recordFactorySkip,
  type ResolvedFactoryLine,
} from '@pair/workflows'
import { LOCK_DIRECTORY, livenessOf } from '@pair/workflows/cli'
import { withFactoryRecordLock } from './record-lock'

type Location = { workingArea: string; file: string; line: string }
type LaunchResult = { kind: 'started' } | { kind: 'skipped'; reason: string }
const ACK_TIMEOUT_MS = 30_000

function launchResult(value: unknown): value is LaunchResult {
  if (typeof value !== 'object' || value === null || !('kind' in value)) return false
  return (
    value.kind === 'started' ||
    (value.kind === 'skipped' && 'reason' in value && typeof value.reason === 'string')
  )
}

async function launch(
  fs: FileSystemService,
  { file, line, workingArea }: Location,
  at: number,
  stopAt?: number,
) {
  const dir = join(workingArea, 'automation', 'factory')
  fs.mkdirSync(dir, { recursive: true })
  const log = join(dir, `${factoryLineKey({ file, line })}.log`)
  const fd = openSync(log, 'a', 0o600)
  try {
    const args = ['factory', '_scheduled', line, String(at), '--factory', file]
    if (stopAt !== undefined) args.push('--stop-at', new Date(stopAt).toISOString())
    const child = fork(process.argv[1]!, args, {
      detached: true,
      stdio: ['ignore', fd, fd, 'ipc'],
    })
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<LaunchResult>((resolve, reject) => {
        timeout = setTimeout(() => {
          child.kill()
          reject(new Error(`Timed out waiting for scheduled start. Log ${log}`))
        }, ACK_TIMEOUT_MS)
        child.once('error', reject)
        child.once('exit', (code, signal) =>
          reject(
            new Error(
              `Scheduled launch exited before acknowledgement (${signal ?? code}). Log ${log}`,
            ),
          ),
        )
        child.once('message', message => {
          if (launchResult(message)) resolve(message)
          else reject(new Error(`Invalid scheduled launch acknowledgement. Log ${log}`))
        })
      })
    } finally {
      clearTimeout(timeout)
      if (child.connected) child.disconnect()
      child.unref()
    }
  } finally {
    closeSync(fd)
  }
}

function lineLock(fs: FileSystemService, at: Location) {
  const path = join(at.workingArea, LOCK_DIRECTORY, factoryLineKey(at))
  const liveness = fs.existsSync(path) ? livenessOf(path).state : 'dead'
  return liveness === 'alive' ? 'running' : liveness === 'unknown' ? 'locked' : 'free'
}

function decide(
  fs: FileSystemService,
  at: Location,
  definition: ResolvedFactoryLine & { cron: string },
) {
  const { starts } = readFactoryRecord(fs, at)
  const latest = Math.max(-Infinity, ...starts.map(start => Date.parse(start.startedAt)))
  const decision = factoryScheduleDecision(
    {
      cron: definition.cron,
      ...(definition.timezone !== undefined && { timezone: definition.timezone }),
      ...(definition['max-delay-minutes'] !== undefined && {
        'max-delay-minutes': definition['max-delay-minutes'],
      }),
      ...(definition.limits?.['frequency-minutes'] !== undefined && {
        frequencyMinutes: definition.limits['frequency-minutes'],
      }),
      ...(definition.limits?.['duration-minutes'] !== undefined && {
        durationMinutes: definition.limits['duration-minutes'],
      }),
    },
    {
      now: Date.now(),
      ...(Number.isFinite(latest) && { lastStartedAt: latest }),
      lock: lineLock(fs, at),
    },
  )
  return decision
}

function fleetLocation(definition: ResolvedFactoryLine): string {
  return definition.fleet !== null ||
    Object.values(definition.steps).some(step => step.fleet !== null)
    ? ' (this machine)'
    : ''
}

export async function tickFactory(
  fs: FileSystemService,
  file: string,
  lines: Readonly<Record<string, ResolvedFactoryLine>>,
  workingArea: string,
): Promise<number> {
  let failed = false
  for (const [line, definition] of Object.entries(lines)) {
    if (definition.on !== 'schedule' || definition.cron === undefined) continue
    const at = { workingArea, file, line }
    try {
      const decision = decide(fs, at, { ...definition, cron: definition.cron })
      if (decision.kind === 'skip') {
        await withFactoryRecordLock(at, () =>
          recordFactorySkip(fs, at, { at: new Date().toISOString(), reason: decision.reason }),
        )
        console.log(`${line}: skipped (${decision.reason})`)
      } else {
        const result = await launch(fs, at, decision.scheduledAt, decision.stopAt)
        const location = fleetLocation(definition)
        console.log(
          result.kind === 'started'
            ? `${line}: started${location}`
            : `${line}: skipped (${result.reason})`,
        )
      }
    } catch (error) {
      failed = true
      const message = error instanceof Error ? error.message : String(error)
      if (message.startsWith('Unreadable factory start record:'))
        console.log(`${line}: skipped (unreadable record)`)
      else console.error(`${line}: ${message}`)
    }
  }
  return failed ? 1 : 0
}
