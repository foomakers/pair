import { join } from 'node:path'
import { formatDecision, type WhenDecision } from '../engine'
import { isTelemetryDirectory } from '../telemetry'
import {
  MAX_LEDGER_BYTES,
  readLedger,
  type HistoricalRow,
  type SourceEvidence,
} from '../telemetry/history-format'
import { readEvidence, verifiesSource } from './telemetry-import'
import { readBounded, type HistoryInventory } from './telemetry-inventory'
import { sessionFiles } from './session-files'
/** A step row with a decision also carries the shared one-line explanation the monitor shows. */
export const explained = (row: HistoricalRow): HistoricalRow =>
  row.type === 'step' && 'decision' in row
    ? { ...row, explain: formatDecision(row.decision as WhenDecision) }
    : row

type History = { instance: string; rows: HistoricalRow[]; bytes: Buffer; copies: string[] }

const copyKeys = (sha256: string, sources: readonly SourceEvidence[]) =>
  sources.map(source => JSON.stringify([sha256, source.source, source.sha256]))

function identity(file: string) {
  const stem = file.slice(0, -'.jsonl'.length)
  const split = stem.lastIndexOf('--')
  if (split <= 0 || !/^[\w-]+$/.test(stem.slice(split + 2))) return undefined
  return { run: stem.slice(0, split), instance: stem.slice(split + 2) }
}

function readRetained(
  path: string,
  root: string,
  named: { run: string; instance: string },
  directory: string | undefined,
): History {
  const bytes = readBounded(path, MAX_LEDGER_BYTES)
  const cardless = directory === 'brainstorming' && named.run.startsWith('brainstorm-')
  const { run, rows, sha256 } = readLedger(bytes, cardless)
  const evidence = readEvidence(path, root)
  if (run !== named.run || !evidence.every(source => verifiesSource(bytes, source)))
    throw new Error('retained ledger does not match its identity or lineage')
  return { instance: named.instance, rows, bytes, copies: copyKeys(sha256, evidence) }
}

function* ledgerFiles(root: string) {
  for (const entry of sessionFiles.readdirSync(root)) {
    if (entry.isFile()) yield { file: entry.name, dir: undefined, path: join(root, entry.name) }
    if (entry.isDirectory() && isTelemetryDirectory(entry.name)) {
      const dir = join(root, entry.name)
      for (const file of sessionFiles.readdirSync(dir).filter(one => one.isFile())) {
        yield { file: file.name, dir: entry.name, path: join(dir, file.name) }
      }
    }
  }
}

function retainedHistories(root: string | undefined, only: string | undefined, issues: string[]) {
  const results = new Map<string, History>()
  if (root === undefined || !sessionFiles.existsSync(root)) return results
  for (const { file, dir, path } of ledgerFiles(root)) {
    if (!file.endsWith('.jsonl')) continue
    const named = identity(file)
    if (named === undefined || (only !== undefined && named.run !== only)) continue
    try {
      if (results.has(file)) throw new Error('retained ledger appears in more than one directory')
      results.set(file, readRetained(path, root, named, dir))
    } catch (error) {
      issues.push(`${file}: ${String(error)}`)
    }
  }
  return results
}

/** Byte equality corroborates common lineage. Restarts with their own lineage remain distinct. */
function distinctCopies(entries: History[]) {
  const aliases = new Map<string, History[]>()
  for (const history of entries) {
    for (const key of history.copies) {
      const known = aliases.get(key) ?? []
      known.push(history)
      aliases.set(key, known)
    }
  }
  const pending = new Set(entries)
  return entries.filter(history => {
    if (!pending.delete(history)) return false
    const component = [history]
    for (const member of component) {
      for (const key of member.copies) {
        for (const alias of aliases.get(key) ?? []) {
          if (pending.delete(alias)) component.push(alias)
        }
        aliases.delete(key)
      }
    }
    return true
  })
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
      retained.set(ledger, {
        instance: named.instance,
        rows: first.rows,
        bytes: Buffer.alloc(0),
        copies: copyKeys(first.sha256, group),
      })
    } else if (!verifiesSource(existing.bytes, first)) {
      issues.push(`${first.source}: retained instance differs from historical source`)
    }
  }
  const entries = [...retained.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, history]) => history)
  return {
    instances: distinctCopies(entries).map(({ instance, rows }) => ({
      instance,
      rows: rows.map(explained),
    })),
    issues,
  }
}
