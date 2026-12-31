import { randomUUID } from 'crypto'
import type { FileSystemService } from '@pair/content-ops'
import {
  MAX_BATCH_BYTES,
  MAX_BATCH_EVENTS,
  type FleetEnvelope,
  type FleetEvent,
  type FleetWireEvent,
} from '../protocol'
import type { ProjectPattern } from '../redaction/project-patterns'
import { sanitize, type SanitizedFleetEvent } from '../redaction/sanitize'
import { fleetFile } from '../runner/local'
import type { LedgerPosition } from './ledger'

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const MAX_BYTES = 50_000_000
const OUTBOX = 'outbox.jsonl'
const OUTBOX_ERROR = 'Fleet outbox.jsonl is unreadable or unwritable'

interface Context {
  readonly hub: string
  readonly runnerId: string
}

interface Cursor extends Context {
  readonly ackedSeq: number
  readonly lastSeq: number
  readonly droppedThrough: number
  readonly ledgerOffsets?: Readonly<Record<string, LedgerPosition | number>>
}

interface Row {
  readonly event: FleetEvent
  readonly at: number
}

type RecoveryEnvelope = Omit<FleetEnvelope, 'id' | 'pairseq'>

/** A v1 hub counts unknown types toward its cursor without projecting them. */
function* evictionMarkers(envelope: RecoveryEnvelope, after: number, through: number) {
  for (let pairseq = after + 1; pairseq <= through; pairseq++) {
    yield {
      ...envelope,
      type: 'pair.fleet.v1.telemetry.evicted',
      id: `evicted-${pairseq}`,
      pairseq,
      data: {},
    }
  }
}

type StoredRow = Omit<FleetEvent, 'specversion' | 'source' | 'pairrunner'> & { at?: number }

const lineOf = (value: unknown) => `${JSON.stringify(value)}\n`
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const isSeq = (value: number) => Number.isSafeInteger(value) && value >= 0

const isDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

function validLedgerPosition(value: unknown): boolean {
  if (typeof value === 'number') return isSeq(value)
  if (value === null || typeof value !== 'object') return false
  const { digest, lines } = value as Partial<LedgerPosition>
  return isDigest(digest) && Array.isArray(lines) && lines.every(isDigest)
}

function validLedgerOffsets(value: unknown): boolean {
  return (
    value === undefined ||
    (value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.values(value).every(validLedgerPosition))
  )
}

function rowLine({ at, event }: Row): string {
  const doc: Partial<Record<keyof FleetEvent, unknown>> = { ...event }
  delete doc.specversion
  delete doc.source
  delete doc.pairrunner
  return lineOf(at === Date.parse(event.time) ? doc : { ...doc, at })
}

function readRows(lines: readonly string[], cursor: Cursor): Row[] {
  let previous = cursor.ackedSeq
  return lines.map(line => {
    const { at, ...doc } = JSON.parse(line) as StoredRow
    const observedAt = at ?? Date.parse(doc.time)
    if (
      !Number.isFinite(observedAt) ||
      !isSeq(doc.pairseq) ||
      doc.pairseq <= previous ||
      doc.pairseq > cursor.lastSeq
    ) {
      throw new Error(OUTBOX_ERROR)
    }
    previous = doc.pairseq
    return {
      at: observedAt,
      event: {
        ...doc,
        specversion: '1.0',
        source: `pair-runner/${cursor.runnerId}`,
        pairrunner: cursor.runnerId,
      } as FleetEvent,
    }
  })
}

function readOutbox(fs: FileSystemService, file: string, { hub, runnerId }: Context) {
  const empty = { hub, runnerId, ackedSeq: 0, lastSeq: 0, droppedThrough: 0 }
  try {
    if (!fs.existsSync(file)) return { cursor: empty, rows: [] }
    const [header, ...body] = fs.readFileSync(file).trimEnd().split('\n')
    const cursor = JSON.parse(header!) as Cursor
    if (typeof cursor.hub !== 'string' || typeof cursor.runnerId !== 'string') {
      throw new Error(OUTBOX_ERROR)
    }
    if (cursor.hub !== hub || cursor.runnerId !== runnerId) {
      return { cursor: empty, rows: [] }
    }
    if (
      ![cursor.ackedSeq, cursor.lastSeq, cursor.droppedThrough].every(isSeq) ||
      !validLedgerOffsets(cursor.ledgerOffsets) ||
      Math.max(cursor.ackedSeq, cursor.droppedThrough) > cursor.lastSeq
    ) {
      throw new Error(OUTBOX_ERROR)
    }
    return { cursor, rows: readRows(body, cursor) }
  } catch {
    throw new Error(OUTBOX_ERROR)
  }
}

const isEvictable = ({ event }: Row) =>
  event.type === 'pair.fleet.v1.telemetry.row' || event.type === 'pair.fleet.v1.log.chunk'

/** Keep state events even if they alone exceed the size limit. */
function trim(rows: readonly Row[], now: number, maxAgeMs: number, maxBytes: number) {
  let droppedThrough = 0
  let bytes = 0
  const sizes = rows.flatMap(row => {
    if (isEvictable(row) && now - row.at > maxAgeMs) {
      droppedThrough = Math.max(droppedThrough, row.event.pairseq)
      return []
    }
    const size = Buffer.byteLength(rowLine(row))
    bytes += size
    return [{ row, size }]
  })
  const kept = []
  for (const { row, size } of sizes) {
    if (bytes > maxBytes && isEvictable(row)) {
      bytes -= size
      droppedThrough = Math.max(droppedThrough, row.event.pairseq)
    } else {
      kept.push(row)
    }
  }
  return { kept, droppedThrough }
}

function withLogOffsets(offset: number | undefined) {
  return (event: SanitizedFleetEvent): SanitizedFleetEvent => {
    if (offset === undefined || event.type !== 'pair.fleet.v1.log.chunk') return event
    const clean = Buffer.from(event.data.text).toString().replaceAll('\0', '\uFFFD')
    const text = Buffer.byteLength(clean) <= 65_536 ? clean : '[TRUNCATED]\n'
    const chunk = { ...event, data: { ...event.data, offset, text } }
    offset += Buffer.byteLength(text)
    return chunk
  }
}

function prepareRows(
  events: readonly unknown[],
  {
    now,
    lastSeq,
    runnerId,
    patterns,
    allowDiscard,
    redactedLogOffset,
  }: {
    now: number
    lastSeq: number
    runnerId: string
    patterns: readonly ProjectPattern[]
    allowDiscard: boolean
    redactedLogOffset: number | undefined
  },
) {
  const rows: Row[] = []
  const applyOffset = withLogOffsets(redactedLogOffset)
  for (const event of events) {
    const sanitized = sanitize(event, patterns, {
      redactedLogText: redactedLogOffset !== undefined,
    })
    if (sanitized.status !== 'accepted' || sanitized.event.pairrunner !== runnerId) {
      // A legacy row or failed redaction must not hold later rows behind it.
      if (allowDiscard) continue
      throw new Error('Invalid Fleet outbox event')
    }
    const next = {
      ...applyOffset(sanitized.event),
      id: randomUUID(),
      pairseq: lastSeq + rows.length + 1,
    }
    if (bytesOf(next) + 2 > MAX_BATCH_BYTES) {
      if (allowDiscard) continue
      throw new Error('Fleet event exceeds a protocol limit')
    }
    if (!isSeq(next.pairseq)) throw new Error('Fleet event exceeds a protocol limit')
    rows.push({ at: now, event: next })
  }
  return rows
}

/** Open under the machine lock. An atomic replacement commits the cursor and events together. */
export const openOutbox = (
  fs: FileSystemService,
  context: Context,
  { maxAgeMs = MAX_AGE_MS, maxBytes = MAX_BYTES } = {},
) => new FleetOutbox(fs, context, maxAgeMs, maxBytes)

export class FleetOutbox {
  private readonly file: string
  private cursor: Cursor
  private rows: Row[]
  private work: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly fs: FileSystemService,
    private readonly context: Context,
    private readonly maxAgeMs: number,
    private readonly maxBytes: number,
  ) {
    this.file = fleetFile(fs, OUTBOX)
    const { cursor, rows } = readOutbox(fs, this.file, context)
    this.cursor = cursor
    this.rows = rows
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.work.then(operation)
    this.work = result.catch(() => undefined)
    return result
  }

  private async persist(next: Cursor, pending: Row[]) {
    const { fs, file } = this
    try {
      await fs.writeFile(`${file}.tmp`, lineOf(next) + pending.map(rowLine).join(''))
      await fs.rename(`${file}.tmp`, file)
    } catch {
      throw new Error(OUTBOX_ERROR)
    }
    this.cursor = next
    this.rows = pending
  }

  get ackedSeq() {
    return this.cursor.ackedSeq
  }

  get droppedThrough() {
    return this.cursor.droppedThrough
  }

  get pending() {
    return this.rows.length
  }

  get lastPendingSeq() {
    return this.rows.at(-1)?.event.pairseq ?? 0
  }

  ledgerPosition(file: string): LedgerPosition | number {
    const offsets = this.cursor.ledgerOffsets
    return offsets && Object.hasOwn(offsets, file) ? offsets[file]! : 0
  }

  append(
    events: readonly unknown[],
    now: number,
    {
      patterns = [],
      after = 0,
      ledger,
      redactedLogOffset,
    }: {
      patterns?: readonly ProjectPattern[]
      after?: number
      redactedLogOffset?: number
      ledger?: { file: string; previous: LedgerPosition | number; position: LedgerPosition }
    } = {},
  ) {
    return this.serial(async () => {
      const { cursor, rows, maxAgeMs, maxBytes, context } = this
      if (ledger && ledger.previous !== this.ledgerPosition(ledger.file)) return []
      const base = Math.max(cursor.lastSeq, after)
      const added = prepareRows(events, {
        now,
        lastSeq: base,
        runnerId: context.runnerId,
        patterns,
        allowDiscard: !!ledger,
        redactedLogOffset,
      })
      if (!added.length && !ledger) return []
      const lastSeq = base + added.length
      const next = {
        ...cursor,
        lastSeq,
        ...(ledger && {
          ledgerOffsets: { ...cursor.ledgerOffsets, [ledger.file]: ledger.position },
        }),
      }
      const headerBytes = Buffer.byteLength(lineOf({ ...next, droppedThrough: lastSeq }))
      const { kept, droppedThrough } = trim(
        [...rows, ...added],
        now,
        maxAgeMs,
        maxBytes - headerBytes,
      )
      await this.persist(
        { ...next, droppedThrough: Math.max(cursor.droppedThrough, droppedThrough) },
        kept,
      )
      return added.map(({ event }) => event)
    })
  }

  acknowledge(seq: number) {
    return this.serial(async () => {
      const { cursor, rows } = this
      if (!isSeq(seq)) throw new Error('Invalid Fleet acknowledgement')
      if (seq <= cursor.ackedSeq) return
      await this.persist(
        { ...cursor, ackedSeq: seq, lastSeq: Math.max(seq, cursor.lastSeq) },
        rows.filter(({ event }) => event.pairseq > seq),
      )
    })
  }

  private *pendingEvents(after: number, recovery?: RecoveryEnvelope): Iterable<FleetWireEvent> {
    const through = this.droppedThrough
    for (const { event } of this.rows) {
      if (event.pairseq <= after) continue
      if (recovery) yield* evictionMarkers(recovery, after, Math.min(through, event.pairseq - 1))
      yield event
      after = event.pairseq
    }
    if (recovery) yield* evictionMarkers(recovery, after, through)
  }

  batch(after: number, recovery?: RecoveryEnvelope): FleetWireEvent[] {
    const batch: FleetWireEvent[] = []
    let bytes = 2 // Array delimiters.
    for (const event of this.pendingEvents(after, recovery)) {
      bytes += bytesOf(event) + Number(batch.length > 0)
      if (bytes > MAX_BATCH_BYTES || batch.length === MAX_BATCH_EVENTS) break
      batch.push(event)
    }
    return batch
  }
}

type SendEvents = (events: readonly FleetWireEvent[]) => Promise<number>

async function postBatch(queue: FleetOutbox, post: SendEvents, events: readonly FleetWireEvent[]) {
  const ack = await post(events)
  await queue.acknowledge(ack)
  return ack
}

/** The runner retains its control event on retry. The transport assigns its durable identity once. */
export function createOutboxSender(open: () => FleetOutbox, post: SendEvents) {
  let outbox: FleetOutbox | undefined
  let sentThrough = 0
  let hubCursor = 0
  const queued = new WeakSet<FleetEvent>()
  const load = () => (outbox ??= open())

  async function flush(recovery?: RecoveryEnvelope): Promise<number> {
    const queue = load()
    const end = Math.max(queue.lastPendingSeq, recovery ? queue.droppedThrough : 0)
    let after = recovery ? hubCursor : Math.max(queue.ackedSeq, sentThrough)
    try {
      while (after < end) {
        const events = queue.batch(after, recovery)
        const last = events.at(-1)
        if (last === undefined) break
        const ack = await postBatch(queue, post, events)
        const restored = ack < hubCursor
        hubCursor = ack
        // The live sender can reach a snapshot beyond a gap. A retry starts at the durable cursor.
        sentThrough = restored ? ack : Math.max(last.pairseq, ack)
        if (restored) break
        after = sentThrough
      }
    } catch (error) {
      sentThrough = queue.ackedSeq
      throw error
    }
    return hubCursor
  }
  return {
    outbox: load,
    flush: () => flush(),
    recoverV1: (envelope: RecoveryEnvelope) => flush(envelope),
    hasGap: () => outbox !== undefined && outbox.droppedThrough > hubCursor,
    hasPending: () => outbox !== undefined && outbox.lastPendingSeq > sentThrough,
    async send(events: readonly FleetEvent[]): Promise<number> {
      const queue = load()
      if (events.length === 0) {
        const ack = await postBatch(queue, post, events)
        return (hubCursor = sentThrough = ack)
      }
      const fresh = events.filter(event => !queued.has(event))
      if (fresh.length) await queue.append(fresh, Date.now(), { after: fresh[0]!.pairseq - 1 })
      fresh.forEach(event => queued.add(event))
      return flush()
    },
  }
}
