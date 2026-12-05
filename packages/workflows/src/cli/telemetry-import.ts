import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  checksum,
  lineageFile,
  MAX_LEDGER_BYTES,
  readLedger,
  readLineage,
  type SourceEvidence,
} from '../telemetry/history-format'
import { acquireRunLock } from './run-lock'
import { readBounded, type HistoryInventory, type SourceReport } from './telemetry-inventory'

type Instance = HistoryInventory['instances'][number]
type Outcome = Omit<SourceReport, 'status'> & {
  status: SourceReport['status'] | 'verified' | 'mismatch'
}

function publish(file: string, contents: string | Buffer, replace = false) {
  const temporary = join(dirname(file), `.${randomUUID()}.tmp`)
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 })
    if (replace) renameSync(temporary, file)
    else linkSync(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export function readEvidence(path: string, root = dirname(path)) {
  const ledger = basename(path)
  const metadata = lineageFile(root, ledger)
  return existsSync(metadata)
    ? readLineage(readBounded(metadata, MAX_LEDGER_BYTES).toString('utf8'), ledger).sources
    : []
}

export function verifiesSource(retained: Buffer, source: SourceEvidence) {
  if (
    retained.length < source.bytes ||
    (retained.length > source.bytes &&
      retained[source.bytes - 1] !== 10 &&
      retained[source.bytes] !== 10)
  )
    return false
  const prefix = retained.subarray(0, source.bytes)
  return checksum(prefix) === source.sha256 && readLedger(prefix).records === source.records
}

function assertLineage(retained: Buffer, sources: readonly SourceEvidence[]) {
  if (!sources.every(source => verifiesSource(retained, source)))
    throw new Error('retained bytes, record count or lineage do not match')
}

const sameEvidence = (a: SourceEvidence, b: SourceEvidence) =>
  a.source === b.source && a.sha256 === b.sha256 && a.bytes === b.bytes && a.records === b.records

function sourceEvidence(instance: Instance): SourceEvidence[] {
  return instance.group.map(({ source, bytes, records, sha256 }) => ({
    source,
    bytes,
    records,
    sha256,
  }))
}

function reconcile(path: string, expected: SourceEvidence[]) {
  const retained = readBounded(path, MAX_LEDGER_BYTES)
  readLedger(retained)
  const recorded = readEvidence(path)
  assertLineage(retained, [...expected, ...recorded])
  if (expected.some(one => !recorded.some(other => sameEvidence(one, other))))
    throw new Error('retained ledger lacks source lineage')
}

function publishInstance(instance: Instance, path: string, expected: SourceEvidence[]) {
  let bytes: Buffer | undefined
  for (const source of instance.group) {
    const data = source.read()
    if (checksum(data) !== source.sha256) throw new Error('source changed since inventory')
    const state = source.readState()
    const { instanceId } =
      state === undefined ? {} : (JSON.parse(state.toString('utf8')) as { instanceId?: string })
    if (instanceId !== source.instance) throw new Error('source instance changed since inventory')
    bytes ??= data
  }
  if (bytes === undefined) throw new Error('no source file found')
  const exists = existsSync(path)
  const retained = exists ? readBounded(path, MAX_LEDGER_BYTES) : bytes
  const prior = readEvidence(path)
  const added = expected.filter(one => !prior.some(other => sameEvidence(one, other)))
  const sources = [...prior, ...added]
  assertLineage(retained, sources)
  if (!exists) publish(path, bytes)
  if (added.length > 0)
    publish(
      lineageFile(dirname(path), instance.ledger),
      JSON.stringify({ ledger: instance.ledger, sources }) + '\n',
      true,
    )
  return !exists
}

function withRunLocks(instance: Instance, runs: string, action: () => boolean) {
  const roots = new Set(
    instance.group.flatMap(one => (one.runRoot === undefined ? [] : [one.runRoot])),
  )
  const first = instance.group[0]!
  const current = resolve(runs, first.run)
  if (existsSync(current)) roots.add(current)
  const releases = []
  try {
    for (const root of [...roots].sort()) {
      const lock = acquireRunLock(root)
      if (lock.kind !== 'acquired') throw new Error('run lock held during import')
      releases.unshift(lock.release)
    }
    return action()
  } finally {
    for (const release of releases) release()
  }
}

function reconcileInstance(
  instance: Instance,
  root: string,
  runs: string,
  mode: 'import' | 'verify' | 'busy',
) {
  const path = join(root, instance.ledger)
  const expected = sourceEvidence(instance)
  let imported = false
  try {
    if (mode === 'busy') throw new Error('another telemetry import is active')
    imported =
      mode === 'import' &&
      withRunLocks(instance, runs, () => publishInstance(instance, path, expected))
    reconcile(path, expected)
    return {
      imported,
      sources: instance.sources.map((source): Outcome => ({ ...source, status: 'verified' })),
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const status = detail === 'run lock held during import' ? 'live' : 'mismatch'
    return {
      imported,
      sources: instance.sources.map((source): Outcome => ({ ...source, status, detail })),
    }
  }
}

export function reconcileHistory(
  inventory: HistoryInventory,
  root: string,
  runs: string,
  mode: 'import' | 'verify',
) {
  const writing = mode === 'import'
  let imported = 0
  const outcomes = new Map<string, Outcome>()
  const instances = inventory.instances.filter(instance => instance.sources[0]?.status === 'ready')
  const lockDirectory = join(root, 'lineage')
  const lock = writing && instances.length > 0 ? beginImport(lockDirectory) : undefined
  try {
    for (const instance of instances) {
      const result = reconcileInstance(
        instance,
        root,
        runs,
        lock?.kind === 'run-locked' ? 'busy' : mode,
      )
      imported += Number(result.imported)
      for (const source of result.sources) outcomes.set(source.source, source)
    }
  } finally {
    if (lock?.kind === 'acquired') lock.release()
  }
  const sources: Outcome[] = inventory.sources.map(source => outcomes.get(source.source) ?? source)
  const verified = sources.filter(one => one.status === 'verified').length
  return { imported, verified, skipped: sources.length - verified, sources }
}

function beginImport(lockDirectory: string) {
  mkdirSync(lockDirectory, { recursive: true, mode: 0o700 })
  return acquireRunLock(lockDirectory)
}
