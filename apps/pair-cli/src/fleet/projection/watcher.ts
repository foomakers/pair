import { dirname, join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import {
  createMemoryFiles,
  FROZEN_WORKFLOW,
  frozenWorkflow,
  migrateStateStatuses,
  readState,
  STATE_FILE,
} from '@pair/workflows'
import { STEP_STATES } from '../protocol/types'
import { isRecord } from '../protocol/validate'
import { loadProjectPatterns, type ProjectPattern } from '../redaction/project-patterns'
import type { TrackedRepo } from '../runner/repos'
import { ledgerIdentity, readLedgerTail } from './ledger'
import { runEnvelope, runTransitions, type RunObservation, type RunnerIdentity } from './mapper'
import type { FleetOutbox } from './outbox'

// Reserve the rest of the five-second observation budget for the sender's poll.
const RESCAN_MS = 3_500
const COALESCE_MS = 40

async function readRun(fs: FileSystemService, dir: string, previous?: RunObservation) {
  try {
    const stateFile = join(dir, STATE_FILE)
    const source = fs.readFileSync(stateFile)
    if (source === previous?.source) return previous
    const files = createMemoryFiles({ [stateFile]: source })
    const run = { dir, files }
    const read = readState(run)
    if (!read || !isRecord(read.steps)) return
    const state = await migrateStateStatuses(run, read)
    if (Object.values(state.steps).some(step => !STEP_STATES.includes(step.state))) return
    if (previous?.state.workflow.hash === state.workflow.hash && previous) {
      return { source, state, workflow: previous.workflow }
    }
    const planFile = join(dir, FROZEN_WORKFLOW)
    files.entries.set(planFile, fs.readFileSync(planFile))
    return { source, state, workflow: frozenWorkflow(run) }
  } catch {
    // A run may not have finished publishing its state and workflow yet.
    return undefined
  }
}

function watchDirectories(fs: FileSystemService, changed: () => void) {
  const watchers = new Map<string, () => void>()
  const visited = new Set<string>()
  let closed = false
  function forget(dir: string) {
    watchers.get(dir)?.()
    watchers.delete(dir)
  }
  function observe(dir: string) {
    if (closed || !fs.watchDirectory) return
    visited.add(dir)
    if (watchers.has(dir)) return
    try {
      watchers.set(
        dir,
        fs.watchDirectory(dir, changed, () => forget(dir)),
      )
    } catch {
      // The directory may not exist, or native watching may be unavailable.
    }
  }
  return {
    observe,
    list(dir: string) {
      observe(dir)
      return fs.readdir(dir).catch(() => [])
    },
    prune() {
      for (const dir of watchers.keys()) if (!visited.has(dir)) forget(dir)
      visited.clear()
    },
    close() {
      closed = true
      for (const dir of watchers.keys()) forget(dir)
    },
  }
}

interface FollowedRepo extends TrackedRepo {
  readonly telemetry: string
}

interface ProjectionOptions {
  readonly repos: readonly FollowedRepo[]
  readonly identity: RunnerIdentity
  readonly outbox: () => FleetOutbox
  readonly after: number
  readonly report: (detail?: string) => Promise<void>
}

interface Scan {
  readonly fs: FileSystemService
  readonly options: ProjectionOptions
  readonly directories: ReturnType<typeof watchDirectories>
  readonly runs: Map<string, RunObservation>
  readonly stop: AbortSignal
}

type Repo = `${string}/${string}`

async function scanRuns(
  scan: Scan,
  { repo, path }: FollowedRepo,
  patterns: readonly ProjectPattern[],
) {
  const { fs, options, directories, runs, stop } = scan
  const working = join(path, '.pair', 'working')
  directories.observe(dirname(working))
  directories.observe(working)
  const root = join(working, 'runs')
  for (const entry of await directories.list(root)) {
    if (!entry.isDirectory() || stop.aborted) continue
    const runId = entry.name
    const dir = join(root, runId)
    directories.observe(dir)
    const previous = runs.get(dir)
    const run = await readRun(fs, dir, previous)
    if (!run || run === previous) continue
    const now = Date.now()
    const coordinates = { repo: repo as Repo, runId, instanceId: run.state.instanceId ?? 'legacy' }
    const events = runTransitions(run, previous, runEnvelope(options.identity, coordinates, now))
    if (events.length)
      await options.outbox().append(events, now, { patterns, after: options.after })
    runs.set(dir, run)
  }
}

async function scanLedgers(
  scan: Scan,
  { repo, telemetry }: FollowedRepo,
  patterns: readonly ProjectPattern[],
) {
  const { fs, options, directories, stop } = scan
  directories.observe(dirname(telemetry))
  async function readFile(dir: string, name: string) {
    const ids = ledgerIdentity(name)
    if (!ids || stop.aborted) return
    const file = join(dir, name)
    const queue = options.outbox()
    const tail = await readLedgerTail(fs, file, ids.runId, queue.ledgerOffset(file))
    if (!tail) return
    const now = Date.now()
    const envelope = runEnvelope(options.identity, { repo: repo as Repo, ...ids }, now)
    const events = tail.rows.map(data => ({
      ...envelope,
      type: 'pair.fleet.v1.telemetry.row',
      data,
    }))
    await queue.append(events, now, {
      patterns,
      after: options.after,
      ledger: { file, offset: tail.offset },
    })
  }
  for (const entry of await directories.list(telemetry)) {
    if (entry.isFile()) await readFile(telemetry, entry.name)
    if (!entry.isDirectory() || entry.name === 'lineage') continue
    const dir = join(telemetry, entry.name)
    for (const file of await directories.list(dir))
      if (file.isFile()) await readFile(dir, file.name)
  }
}

async function scanRepos(scan: Scan) {
  let detail: string | undefined
  for (const repo of scan.options.repos) {
    if (scan.stop.aborted) break
    try {
      const patterns = loadProjectPatterns(repo.path, scan.fs)
      await scanRuns(scan, repo, patterns)
      await scanLedgers(scan, repo, patterns)
    } catch (error) {
      detail ??= error instanceof Error ? error.message : 'Fleet projection could not read runs'
    }
  }
  scan.directories.prune()
  if (!scan.stop.aborted) await scan.options.report(detail).catch(() => undefined)
}

/** Watches live runs while the sender retries independently. Closing drains local writes. */
export function watchProjection(fs: FileSystemService, options: ProjectionOptions) {
  const controller = new AbortController()
  const directories = watchDirectories(fs, schedule)
  const scan: Scan = { fs, options, directories, runs: new Map(), stop: controller.signal }
  let pending = false
  let scheduled: ReturnType<typeof setTimeout> | undefined
  let scanning: Promise<void> | undefined

  function schedule() {
    if (scan.stop.aborted) return
    pending = true
    if (scheduled || scanning) return
    scheduled = setTimeout(() => {
      scheduled = undefined
      pending = false
      scanning = scanRepos(scan).finally(() => {
        scanning = undefined
        if (pending) schedule()
      })
    }, COALESCE_MS)
  }

  const fallback = setInterval(schedule, RESCAN_MS)
  schedule()
  return async () => {
    controller.abort()
    clearTimeout(scheduled)
    clearInterval(fallback)
    directories.close()
    await scanning
  }
}
