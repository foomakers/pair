import { fork } from 'node:child_process'
import { join } from 'node:path'
import { openAppendFile, type FileSystemService } from '@pair/content-ops'
import {
  factoryLineKey,
  factoryScheduleDecision,
  readFactoryRecord,
  recordFactorySkip,
  type FactoryStart,
  type ResolvedFactoryLine,
} from '@pair/workflows'
import { LOCK_DIRECTORY, livenessOf, type Liveness } from '@pair/workflows/cli'
import { withFactoryRecordLock } from './record-lock'

export type FactoryLineLocation = { workingArea: string; file: string; line: string }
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
  { file, line, workingArea }: FactoryLineLocation,
  at: number,
  stopAt?: number,
) {
  const dir = join(workingArea, 'automation', 'factory')
  fs.mkdirSync(dir, { recursive: true })
  const log = join(dir, `${factoryLineKey({ file, line })}.log`)
  const output = await openAppendFile(log)
  try {
    const args = ['factory', '_scheduled', line, String(at), '--factory', file]
    if (stopAt !== undefined) args.push('--stop-at', new Date(stopAt).toISOString())
    const child = fork(process.argv[1]!, args, {
      detached: true,
      stdio: ['ignore', output.fd, output.fd, 'ipc'],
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
    await output.close()
  }
}

export function readFactoryLineLock(fs: FileSystemService, at: FactoryLineLocation) {
  const path = join(at.workingArea, LOCK_DIRECTORY, factoryLineKey(at))
  return fs.existsSync(path) ? livenessOf(path) : undefined
}

const scheduleLock = { alive: 'running', dead: 'free', unknown: 'locked' } as const

export function scheduleFactoryLine(
  definition: ResolvedFactoryLine & { cron: string },
  {
    starts,
    now,
    lock,
  }: { starts: readonly FactoryStart[]; now: number; lock: Liveness | undefined },
) {
  const latest = Math.max(-Infinity, ...starts.map(start => Date.parse(start.startedAt)))
  const { cron, timezone, limits, 'max-delay-minutes': maxDelayMinutes } = definition
  const { 'frequency-minutes': frequencyMinutes, 'duration-minutes': durationMinutes } =
    limits ?? {}
  return factoryScheduleDecision(
    {
      cron,
      ...(timezone !== undefined && { timezone }),
      ...(maxDelayMinutes !== undefined && { 'max-delay-minutes': maxDelayMinutes }),
      ...(frequencyMinutes !== undefined && { frequencyMinutes }),
      ...(durationMinutes !== undefined && { durationMinutes }),
    },
    {
      now,
      ...(Number.isFinite(latest) && { lastStartedAt: latest }),
      lock: lock === undefined ? 'free' : scheduleLock[lock.state],
    },
  )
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
      const { starts } = readFactoryRecord(fs, at)
      const decision = scheduleFactoryLine(
        { ...definition, cron: definition.cron },
        { starts, now: Date.now(), lock: readFactoryLineLock(fs, at) },
      )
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
