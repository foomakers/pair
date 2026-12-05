import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import AdmZip from 'adm-zip'
import { retainedLedgerName } from '../telemetry'
import {
  historicalInstance,
  isLegacyLedgerName,
  MAX_LEDGER_BYTES,
  readLedger,
} from '../telemetry/history-format'

const STATE = 'state.json'
const MAX_ZIP_BYTES = 300 * 1024 * 1024
const MAX_ENTRIES = 30_000
const MAX_STATE_BYTES = 4 * 1024 * 1024
const MAX_HISTORY_BYTES = 128 * 1024 * 1024

type Locator = {
  source: string
  path: string
  read: () => Buffer
  readState: () => Buffer | undefined
  runRoot?: string
}

type Candidate = ReturnType<typeof readLedger> &
  Locator & {
    slot: string
    instance: string | undefined
    live: boolean
  }

export type SourceReport = {
  source: string
  status: 'ready' | 'duplicate' | 'live' | 'unreadable' | 'conflict'
  detail?: string
  ledger?: string
  sha256?: string
  records?: number
  bytes?: number
}

export function readBounded(path: string, max: number): Buffer {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(file)
    if (!stat.isFile() || stat.size > max) throw new Error('invalid file type or size')
    const bytes = Buffer.alloc(stat.size + 1)
    let read = 0
    while (read < bytes.length) {
      const count = readSync(file, bytes, read, bytes.length - read, null)
      if (count === 0) break
      read += count
    }
    if (read !== stat.size) throw new Error('file changed size during read')
    return bytes.subarray(0, read)
  } finally {
    closeSync(file)
  }
}

function* tree(dir: string, depth = 0, budget = { seen: 0 }): Generator<Locator> {
  if (depth > 32) throw new Error('directory depth exceeds limit')
  if (!lstatSync(dir).isDirectory()) throw new Error('expected a real directory')
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
  for (const entry of entries) {
    if (++budget.seen > MAX_ENTRIES) throw new Error('directory entry count exceeds limit')
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* tree(path, depth + 1, budget)
    else if (isLegacyLedgerName(entry.name)) {
      const state = join(dir, STATE)
      yield {
        source: path,
        path: path.split(sep).join('/'),
        read: () => readBounded(path, MAX_LEDGER_BYTES),
        readState: () => (existsSync(state) ? readBounded(state, MAX_STATE_BYTES) : undefined),
        runRoot: dir,
      }
    }
  }
}

function safeZipName(name: string) {
  return (
    !/[\\:]/.test(name) &&
    !Array.from(name).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
    name
      .replace(/\/$/, '')
      .split('/')
      .every(part => part !== '' && part !== '.' && part !== '..')
  )
}

function readEntry(entry: AdmZip.IZipEntry, limit: number): Buffer {
  const mode = entry.attr >>> 16
  const fileType = mode & 0o170000
  if (
    entry.isDirectory ||
    (fileType !== 0 && fileType !== 0o100000) ||
    entry.header.size <= 0 ||
    entry.header.size > limit
  )
    throw new Error('invalid ZIP entry type or size')
  const bytes = entry.getData()
  if (bytes.length !== entry.header.size) throw new Error('ZIP entry size mismatch')
  return bytes
}

function* archive(path: string): Generator<Locator> {
  const before = lstatSync(path)
  const zip = new AdmZip(readBounded(path, MAX_ZIP_BYTES))
  if (zip.getEntryCount() > MAX_ENTRIES) throw new Error('ZIP entry count exceeds limit')
  const entries = new Map<string, AdmZip.IZipEntry>()
  for (const entry of zip.getEntries()) {
    const name = entry.rawEntryName.toString('utf8')
    if (basename(name) !== STATE && !isLegacyLedgerName(basename(name))) continue
    if (!safeZipName(name) || entries.has(name)) throw new Error('invalid or duplicate ZIP path')
    entries.set(name, entry)
  }
  for (const [name, entry] of entries) {
    if (!isLegacyLedgerName(basename(name))) continue
    const state = entries.get(`${name.slice(0, name.lastIndexOf('/') + 1)}${STATE}`)
    yield {
      source: `${path}!/${name}`,
      path: name,
      read: () => {
        const after = lstatSync(path)
        if (
          after.dev !== before.dev ||
          after.ino !== before.ino ||
          after.mtimeMs !== before.mtimeMs ||
          after.size !== before.size
        )
          throw new Error('ZIP changed during inventory')
        return readEntry(entry, MAX_LEDGER_BYTES)
      },
      readState: () => (state === undefined ? undefined : readEntry(state, MAX_STATE_BYTES)),
    }
  }
}

function legacyTrail(path: string, run: string) {
  const parts = path.split('/')
  const index = parts.lastIndexOf(run, parts.length - 2)
  const trail = parts.slice(index + 1, -1)
  if (index < 0 || (trail.length > 0 && (trail[0] !== 'archive' || trail.length < 2)))
    throw new Error('ledger location does not establish run lineage')
  return trail
}

const holdsRun = (root: string) =>
  existsSync(join(root, 'run.lock')) || existsSync(join(root, 'run.lock.reclaim'))

function locate(input: Locator, data: Buffer): Candidate {
  const evidence = readLedger(data)
  const trail = legacyTrail(input.path, evidence.run)
  const slot = trail.join('/') || 'current'
  const state = input.readState()
  const { instanceId } =
    state === undefined ? {} : (JSON.parse(state.toString('utf8')) as { instanceId?: string })
  retainedLedgerName(
    evidence.run,
    instanceId ?? historicalInstance(evidence.run, slot, evidence.sha256),
  )
  const runRoot =
    input.runRoot === undefined ? undefined : resolve(input.runRoot, ...trail.map(() => '..'))
  const live = runRoot !== undefined && slot === 'current' && holdsRun(runRoot)
  return {
    ...input,
    ...evidence,
    slot,
    instance: instanceId,
    live,
    ...(runRoot !== undefined && { runRoot }),
  }
}

function bucket(candidates: Candidate[], keyOf: (candidate: Candidate) => string) {
  const grouped = new Map<string, Candidate[]>()
  for (const candidate of candidates) {
    const key = keyOf(candidate)
    const group = grouped.get(key)
    if (group === undefined) grouped.set(key, [candidate])
    else group.push(candidate)
  }
  return grouped
}

function groups(candidates: Candidate[]) {
  const locations = bucket(candidates, one => JSON.stringify([one.run, one.slot]))
  return bucket(candidates, one => {
    const same = locations.get(JSON.stringify([one.run, one.slot])) ?? []
    const known = new Set(
      same
        .filter(copy => copy.sha256 === one.sha256)
        .flatMap(copy => (copy.instance === undefined ? [] : [copy.instance])),
    )
    const id = one.instance ?? (known.size === 1 ? [...known][0] : undefined)
    if (id === undefined) return `slot:${JSON.stringify([one.run, one.slot])}`
    return `id:${JSON.stringify([one.run, id])}`
  })
}

function reportGroup(key: string, group: Candidate[]) {
  const first = group[0]!
  const id = key.startsWith('id:')
    ? (JSON.parse(key.slice(3)) as [string, string])[1]
    : historicalInstance(first.run, first.slot, first.sha256)
  const ledger = retainedLedgerName(first.run, id)
  const conflict = group.some(one => one.sha256 !== first.sha256)
  const live = group.some(one => one.live)
  const sources = group.map(
    (one, index): SourceReport => ({
      source: one.source,
      ledger,
      sha256: one.sha256,
      records: one.records,
      bytes: one.bytes,
      status: conflict ? 'conflict' : live ? 'live' : index === 0 ? 'ready' : 'duplicate',
    }),
  )
  return { ledger, group, sources }
}

export function inventoryHistory(runs: string, sources: readonly string[]) {
  const problems: SourceReport[] = []
  const candidates: Candidate[] = []
  let bytes = 0
  const unreadable = (source: string, error: unknown) =>
    problems.push({
      source,
      status: 'unreadable',
      detail: error instanceof Error ? error.message : String(error),
    })
  for (const path of new Set(
    [...(existsSync(runs) ? [runs] : []), ...sources].map(path => resolve(path)),
  )) {
    try {
      const entries = path.toLowerCase().endsWith('.zip') ? archive(path) : tree(path)
      for (const entry of entries) {
        if (candidates.length + problems.length >= MAX_ENTRIES || bytes >= MAX_HISTORY_BYTES)
          throw new Error('history inventory exceeds limit')
        try {
          const data = entry.read()
          bytes += data.length
          candidates.push(locate(entry, data))
        } catch (error) {
          unreadable(entry.source, error)
        }
      }
    } catch (error) {
      unreadable(path, error)
    }
  }
  const instances = [...groups(candidates)].map(([key, group]) => reportGroup(key, group))
  return { instances, sources: [...instances.flatMap(instance => instance.sources), ...problems] }
}

export type HistoryInventory = ReturnType<typeof inventoryHistory>
