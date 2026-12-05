import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_LEDGER_BYTES, readLedger, type HistoricalRow } from '../telemetry/history-format'
import { readEvidence, verifiesSource } from './telemetry-import'
import { readBounded, type HistoryInventory } from './telemetry-inventory'

type History = { instance: string; rows: HistoricalRow[]; bytes: Buffer }

function identity(file: string) {
  const stem = file.slice(0, -'.jsonl'.length)
  const split = stem.lastIndexOf('--')
  if (split <= 0 || !/^[\w-]+$/.test(stem.slice(split + 2))) return undefined
  return { run: stem.slice(0, split), instance: stem.slice(split + 2) }
}

function readRetained(path: string, named: { run: string; instance: string }): History {
  const bytes = readBounded(path, MAX_LEDGER_BYTES)
  const { run, rows } = readLedger(bytes)
  if (run !== named.run || !readEvidence(path).every(source => verifiesSource(bytes, source)))
    throw new Error('retained ledger does not match its identity or lineage')
  return { instance: named.instance, rows, bytes }
}

function retainedHistories(root: string | undefined, only: string | undefined, issues: string[]) {
  const results = new Map<string, History>()
  if (root === undefined || !existsSync(root)) return results
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.name.endsWith('.jsonl')) continue
    const named = identity(entry.name)
    if (named === undefined || (only !== undefined && named.run !== only)) continue
    try {
      results.set(entry.name, readRetained(join(root, entry.name), named))
    } catch (error) {
      issues.push(`${entry.name}: ${String(error)}`)
    }
  }
  return results
}

export function readHistory(inventory: HistoryInventory, root?: string, only?: string) {
  const issues = inventory.sources.flatMap(one => {
    if (one.status !== 'unreadable' && one.status !== 'conflict') return []
    if (only !== undefined && !one.source.includes(`/${only}/`)) return []
    return [`${one.source}: ${one.detail ?? one.status}`]
  })
  const retained = retainedHistories(root, only, issues)
  for (const { ledger, group, sources } of inventory.instances) {
    const first = group[0]!
    if (only !== undefined && first.run !== only) continue
    if (sources[0]?.status === 'conflict') continue
    const existing = retained.get(ledger)
    if (existing === undefined) {
      const named = identity(ledger)!
      retained.set(ledger, { instance: named.instance, rows: first.rows, bytes: Buffer.alloc(0) })
    } else if (!verifiesSource(existing.bytes, first)) {
      issues.push(`${first.source}: retained instance differs from historical source`)
    }
  }
  const entries = [...retained.entries()].sort(([a], [b]) => a.localeCompare(b))
  return { instances: entries.map(([, { instance, rows }]) => ({ instance, rows })), issues }
}
