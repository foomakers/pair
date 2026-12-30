import { createHash } from 'node:crypto'
import { join } from 'node:path'

export const MAX_LEDGER_BYTES = 16 * 1024 * 1024
export const isLegacyLedgerName = (name: string) => /^telemetry[\w.-]*\.jsonl$/.test(name)
export const checksum = (data: Uint8Array | string) =>
  `sha256:${createHash('sha256').update(data).digest('hex')}`

export const historicalInstance = (run: string, slot: string, sha256: string) =>
  `legacy-${checksum(JSON.stringify([run, slot, sha256])).slice(7, 39)}`

export interface SourceEvidence {
  source: string
  sha256: string
  bytes: number
  records: number
}

export const lineageFile = (root: string, ledger: string) =>
  join(root, 'lineage', `${checksum(ledger).slice(7)}.json`)

export interface LedgerLineage {
  ledger: string
  sources: SourceEvidence[]
}

export function readLineage(text: string, ledger: string): LedgerLineage {
  const parsed = JSON.parse(text) as Partial<LedgerLineage> | null
  if (
    parsed?.ledger !== ledger ||
    !Array.isArray(parsed.sources) ||
    !parsed.sources.every(validSource)
  )
    throw new Error('invalid retained ledger lineage')
  return parsed as LedgerLineage
}

const validSource = (one: SourceEvidence | null) =>
  one !== null &&
  typeof one.source === 'string' &&
  /^sha256:[a-f0-9]{64}$/.test(one.sha256) &&
  Number.isSafeInteger(one.bytes) &&
  one.bytes > 0 &&
  one.bytes <= MAX_LEDGER_BYTES &&
  Number.isSafeInteger(one.records) &&
  one.records > 0

export interface HistoricalRow {
  type: 'step' | 'run' | 'supervisor' | 'reopen'
  schema: 1 | 2
  run: string
  workflow: string
  card?: string
  telemetryDirectory?: string
  status?: string
  durationMs: number
  step?: string
  reconstructed?: boolean | string
  /** The `when` decision of a step row (declared scalars only) and its one-line explanation. */
  decision?: unknown
  explain?: string
}

function readRow(line: string, index: number, cardless: boolean): HistoricalRow {
  const row = JSON.parse(line) as Partial<HistoricalRow> | null
  if (row === null || !hasRowIdentity(row, cardless) || !hasRowOutcome(row))
    throw new Error(`invalid telemetry record at line ${index + 1}`)
  return row as HistoricalRow
}

const hasRowIdentity = (row: Partial<HistoricalRow>, cardless: boolean) =>
  (row.schema === 1 || row.schema === 2) &&
  [row.run, row.workflow].every(value => typeof value === 'string' && value !== '') &&
  ((cardless && row.card === undefined) || (typeof row.card === 'string' && row.card.trim() !== ''))

const hasRowOutcome = (row: Partial<HistoricalRow>) =>
  typeof row.durationMs === 'number' &&
  Number.isFinite(row.durationMs) &&
  row.durationMs >= 0 &&
  ['step', 'run', 'supervisor', 'reopen'].includes(row.type ?? '') &&
  (row.type !== 'step' || typeof row.step === 'string') &&
  (row.type === 'supervisor' || row.type === 'reopen' || typeof row.status === 'string')

export function readLedger(data: Uint8Array, cardless = false) {
  if (data.length === 0 || data.length > MAX_LEDGER_BYTES) throw new Error('invalid ledger size')
  const lines = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data).split('\n')
  const rows = lines.flatMap((line, index) =>
    line.trim() === '' ? [] : [readRow(line, index, cardless)],
  )
  const first = rows[0]
  if (first === undefined || rows.some(row => row.run !== first.run || row.card !== first.card))
    throw new Error('ledger has missing or inconsistent run identity')
  return { rows, run: first.run, sha256: checksum(data), records: rows.length, bytes: data.length }
}
