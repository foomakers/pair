import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { LimitReason } from '../engine/limits'
import { writeAtomic } from '../engine/store'
import type { RunFiles } from '../engine/types'

const HISTORY_SIZE = 20
const RESULTS = ['ok', 'failed', 'interrupted'] as const
export type FactoryStartResult = (typeof RESULTS)[number]

/** Half-open range of new step rows, with the time spent settling any earlier rows. */
export type FactoryStepRange = {
  readonly card: string
  readonly ledger: string
  readonly from: number
  readonly to: number
  readonly durations?: readonly number[]
  readonly settledMs?: number
}

export type FactoryStart = {
  readonly startedAt: string
  readonly trigger: 'manual' | 'scheduled'
  readonly cardIds: readonly string[]
  readonly spendId?: string
  readonly stepRanges?: readonly FactoryStepRange[]
} & (
  | { readonly endedAt?: never; readonly result?: never; readonly stopReason?: never }
  | {
      readonly endedAt: string
      readonly result: FactoryStartResult
      readonly stopReason?: LimitReason
    }
)

export type FactorySkip = {
  readonly at: string
  readonly reason: 'not due' | 'too soon' | 'already running' | 'locked' | 'missed'
}
export type FactoryRecord = {
  readonly starts: readonly FactoryStart[]
  readonly lastSkip?: FactorySkip
}

type LineIdentity = { readonly file: string; readonly line: string }
type RecordLocation = LineIdentity & { readonly workingArea: string }

export function factoryLineKey({ file, line }: LineIdentity): string {
  const key = createHash('sha256')
    .update(JSON.stringify([file, line]))
    .digest('hex')
  return `factory-${key}`
}

function recordPath(at: RecordLocation): string {
  return join(at.workingArea, 'automation', 'factory', `${factoryLineKey(at)}.json`)
}

function timestamp(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString() === value
}

function validStepRangeTimes({ from, to, durations, settledMs }: FactoryStepRange): boolean {
  const hasSpend =
    settledMs === undefined ? to > from : from > 0 && Number.isFinite(settledMs) && settledMs > 0
  return (
    hasSpend &&
    (durations === undefined ||
      (Array.isArray(durations) &&
        durations.length === to - from &&
        durations.every(ms => Number.isFinite(ms) && ms >= 0)))
  )
}

function validStepRange(value: unknown): value is FactoryStepRange {
  if (value === null || typeof value !== 'object') return false
  const range = value as FactoryStepRange
  const { card, ledger, from, to, durations, settledMs } = range
  const validBounds = [from, to].every(Number.isSafeInteger) && from >= 0 && to >= from
  return (
    validBounds &&
    Object.keys(value).length ===
      4 + Number(durations !== undefined) + Number(settledMs !== undefined) &&
    typeof card === 'string' &&
    typeof ledger === 'string' &&
    /^[\w][\w.-]*--[\w-]+\.jsonl$/.test(ledger) &&
    validStepRangeTimes(range)
  )
}

function validSpendFields(start: Partial<FactoryStart>, keys: number): boolean {
  const hasId = 'spendId' in start
  const hasRanges = 'stepRanges' in start
  return (
    keys === Number(hasId) + Number(hasRanges) &&
    (!hasId ||
      (typeof start.spendId === 'string' &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(start.spendId))) &&
    (!hasRanges || (Array.isArray(start.stepRanges) && start.stepRanges.every(validStepRange)))
  )
}

function validEnd(start: Partial<FactoryStart>, keys: number): boolean {
  const { endedAt, result, stopReason } = start
  const hasEnd = endedAt !== undefined || result !== undefined
  if (hasEnd && (!timestamp(endedAt) || result === undefined || !RESULTS.includes(result)))
    return false
  if (
    stopReason !== undefined &&
    (!hasEnd || !['window-end', 'budget-reached'].includes(stopReason))
  )
    return false
  return validSpendFields(start, keys - (hasEnd ? 5 : 3) - Number(stopReason !== undefined))
}

function validStart(value: unknown): value is FactoryStart {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const start = value as Partial<FactoryStart>
  const { startedAt, trigger, cardIds } = start
  return (
    timestamp(startedAt) &&
    (trigger === 'manual' || trigger === 'scheduled') &&
    Array.isArray(cardIds) &&
    cardIds.every(id => typeof id === 'string' && id.trim() !== '') &&
    validEnd(start, Object.keys(value).length)
  )
}

function readRecord(files: RunFiles, path: string): string | undefined {
  try {
    return files.readFileSync(path)
  } catch (error) {
    if (
      error instanceof Error &&
      ('code' in error ? error.code === 'ENOENT' : !files.existsSync(path))
    )
      return undefined
    throw error
  }
}

function validSkip(value: unknown): value is FactorySkip {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const skip = value as FactorySkip
  return (
    Object.keys(value).length === 2 &&
    timestamp(skip.at) &&
    ['not due', 'too soon', 'already running', 'locked', 'missed'].includes(skip.reason)
  )
}

function validRecord(record: unknown): record is FactoryRecord {
  return (
    record !== null &&
    typeof record === 'object' &&
    'starts' in record &&
    Object.keys(record).every(key => key === 'starts' || key === 'lastSkip') &&
    (!('lastSkip' in record) || validSkip(record.lastSkip)) &&
    Array.isArray(record.starts) &&
    record.starts.length <= HISTORY_SIZE &&
    record.starts.every(validStart)
  )
}

/** Starts in append order, including any left unfinished by a crash. */
export function readFactoryRecord(files: RunFiles, at: RecordLocation): FactoryRecord {
  const path = recordPath(at)
  try {
    const source = readRecord(files, path)
    if (source === undefined) return { starts: [] }
    const record: unknown = JSON.parse(source)
    if (!validRecord(record)) throw new Error('invalid start history')
    return record as FactoryRecord
  } catch (cause) {
    throw new Error(`Unreadable factory start record: ${path}`, { cause })
  }
}

export function readFactoryStarts(files: RunFiles, at: RecordLocation): readonly FactoryStart[] {
  return readFactoryRecord(files, at).starts
}

export async function recordFactorySkip(
  files: RunFiles,
  at: RecordLocation,
  lastSkip: FactorySkip,
) {
  const path = recordPath(at)
  const record = readFactoryRecord(files, at)
  await files.mkdir(dirname(path), { recursive: true })
  await writeAtomic(files, path, `${JSON.stringify({ ...record, lastSkip }, null, 2)}\n`)
}

/** Hold the line lock from this append through the returned progress and finish writes. */
export async function recordFactoryStart(
  files: RunFiles,
  at: RecordLocation,
  trigger: FactoryStart['trigger'],
  spendId?: string,
) {
  const path = recordPath(at)
  const record = readFactoryRecord(files, at)
  const previous = record.starts.slice(1 - HISTORY_SIZE)
  const startedAt = new Date().toISOString()
  const identity = { startedAt, trigger, ...(spendId !== undefined && { spendId }) }
  const save = (start: FactoryStart, lastSkip: FactorySkip | undefined) =>
    writeAtomic(
      files,
      path,
      `${JSON.stringify({ starts: [...previous, start], ...(lastSkip !== undefined && { lastSkip }) }, null, 2)}\n`,
    )
  await files.mkdir(dirname(path), { recursive: true })
  await save({ ...identity, cardIds: [] }, record.lastSkip)
  return (
    result: FactoryStartResult | undefined,
    cardIds: readonly string[],
    stepRanges?: readonly FactoryStepRange[],
    stopReason?: LimitReason,
  ) =>
    save(
      {
        ...identity,
        cardIds,
        ...(result !== undefined && {
          endedAt: new Date().toISOString(),
          result,
          ...(stopReason !== undefined && { stopReason }),
        }),
        ...(stepRanges !== undefined && { stepRanges }),
      },
      readFactoryRecord(files, at).lastSkip,
    )
}
