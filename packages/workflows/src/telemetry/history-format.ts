import { createHash } from 'node:crypto'

export const MAX_LEDGER_BYTES = 16 * 1024 * 1024
export const checksum = (data: Buffer | string) =>
  `sha256:${createHash('sha256').update(data).digest('hex')}`

export const historicalInstance = (run: string, slot: string, sha256: string) =>
  `legacy-${checksum(JSON.stringify([run, slot, sha256])).slice(7, 47)}`

export interface HistoricalRow {
  type: 'step' | 'run' | 'supervisor'
  schema: 1 | 2
  run: string
  workflow: string
  card: string
  status?: string
  durationMs: number
  step?: string
  reconstructed?: boolean
}

function readRow(line: string, index: number): HistoricalRow {
  const row = JSON.parse(line) as Partial<HistoricalRow> | null
  if (row === null || !hasRowIdentity(row) || !hasRowOutcome(row))
    throw new Error(`invalid telemetry record at line ${index + 1}`)
  return row as HistoricalRow
}

const hasRowIdentity = (row: Partial<HistoricalRow>) =>
  (row.schema === 1 || row.schema === 2) &&
  [row.run, row.workflow, row.card].every(value => typeof value === 'string' && value !== '')

const hasRowOutcome = (row: Partial<HistoricalRow>) =>
  typeof row.durationMs === 'number' &&
  Number.isFinite(row.durationMs) &&
  row.durationMs >= 0 &&
  ['step', 'run', 'supervisor'].includes(row.type ?? '') &&
  (row.type !== 'step' || typeof row.step === 'string') &&
  (row.type === 'supervisor' || typeof row.status === 'string')

export function readLedger(data: Buffer) {
  if (data.length === 0 || data.length > MAX_LEDGER_BYTES) throw new Error('invalid ledger size')
  const lines = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data).split('\n')
  const rows = lines.flatMap((line, index) => (line.trim() === '' ? [] : [readRow(line, index)]))
  const first = rows[0]
  if (first === undefined || rows.some(row => row.run !== first.run || row.card !== first.card))
    throw new Error('ledger has missing or inconsistent run identity')
  return { rows, run: first.run, sha256: checksum(data), records: rows.length, bytes: data.length }
}
