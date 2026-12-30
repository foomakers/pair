import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { writeAtomic } from '../engine/store'
import type { RunFiles } from '../engine/types'

const HISTORY_SIZE = 20
const RESULTS = ['ok', 'failed', 'interrupted'] as const
export type FactoryStartResult = (typeof RESULTS)[number]

export type FactoryStart = {
  readonly startedAt: string
  readonly trigger: 'manual' | 'scheduled'
  readonly cardIds: readonly string[]
} & (
  | { readonly endedAt?: never; readonly result?: never }
  | { readonly endedAt: string; readonly result: FactoryStartResult }
)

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

function validEnd({ endedAt, result }: Partial<FactoryStart>, keys: number): boolean {
  return endedAt === undefined && result === undefined
    ? keys === 3
    : keys === 5 && timestamp(endedAt) && result !== undefined && RESULTS.includes(result)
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

/** Starts in append order, including any left unfinished by a crash. */
export function readFactoryStarts(files: RunFiles, at: RecordLocation): readonly FactoryStart[] {
  const path = recordPath(at)
  try {
    const source = readRecord(files, path)
    if (source === undefined) return []
    const record: unknown = JSON.parse(source)
    if (
      record === null ||
      typeof record !== 'object' ||
      !('starts' in record) ||
      Object.keys(record).length !== 1 ||
      !Array.isArray(record.starts) ||
      record.starts.length > HISTORY_SIZE ||
      !record.starts.every(validStart)
    )
      throw new Error('invalid start history')
    return record.starts
  } catch (cause) {
    throw new Error(`Unreadable factory start record: ${path}`, { cause })
  }
}

/** Hold the line lock from this append through the returned finish write. */
export async function recordFactoryStart(
  files: RunFiles,
  at: RecordLocation,
  trigger: FactoryStart['trigger'],
) {
  const path = recordPath(at)
  const previous = readFactoryStarts(files, at).slice(1 - HISTORY_SIZE)
  const startedAt = new Date().toISOString()
  const save = (start: FactoryStart) =>
    writeAtomic(files, path, `${JSON.stringify({ starts: [...previous, start] }, null, 2)}\n`)
  await files.mkdir(dirname(path), { recursive: true })
  await save({ startedAt, trigger, cardIds: [] })
  return (result: FactoryStartResult, cardIds: readonly string[]) =>
    save({ startedAt, trigger, cardIds, endedAt: new Date().toISOString(), result })
}
