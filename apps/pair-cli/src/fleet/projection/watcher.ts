import { dirname, join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import {
  createMemoryFiles,
  FROZEN_WORKFLOW,
  frozenWorkflow,
  hashOf,
  migrateStateStatuses,
  progress,
  readState,
  STATE_FILE,
} from '@pair/workflows'
import { FLEET_V2_PARENT, FLEET_V2_PROGRESS, STEP_STATES } from '../protocol/types'
import { isRecord } from '../protocol/validate'
import { loadProjectPatterns, type ProjectPattern } from '../redaction/project-patterns'
import type { SanitizedFleetEvent } from '../redaction/sanitize'
import type { TrackedRepo } from '../runner/repos'
import { ledgerIdentity, readLedgerTail } from './ledger'
import {
  runEnvelope,
  runStatus,
  runTransitions,
  type RunObservation,
  type RunnerIdentity,
} from './mapper'
import type { FleetOutbox } from './outbox'
import { runSnapshot } from './snapshot'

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
    if (previous && previous.state.workflow.hash === state.workflow.hash) {
      return { source, state, workflow: previous.workflow }
    }
    const planFile = join(dir, FROZEN_WORKFLOW)
    const plan = fs.readFileSync(planFile)
    if (hashOf(plan) !== state.workflow.hash) return
    files.entries.set(planFile, plan)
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
  readonly protocol?: () => number
  readonly observeLogs?: (
    repo: TrackedRepo,
    runs: readonly ObservedRun[],
    patterns: readonly ProjectPattern[],
  ) => Promise<void>
  readonly report: (detail?: string) => Promise<void>
}

interface Scan {
  readonly fs: FileSystemService
  readonly options: ProjectionOptions
  readonly directories: ReturnType<typeof watchDirectories>
  readonly runs: Map<string, RunObservation>
  readonly progress: Map<string, string>
  readonly stop: AbortSignal
  activeRuns: number
}

type Repo = `${string}/${string}`

interface ObservedRun {
  readonly runId: string
  readonly run: RunObservation
}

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
  const observed: ObservedRun[] = []
  for (const entry of await directories.list(root)) {
    if (!entry.isDirectory() || stop.aborted) continue
    const runId = entry.name
    const dir = join(root, runId)
    directories.observe(dir)
    const previous = runs.get(dir)
    const run = await readRun(fs, dir, previous)
    if (!run) continue
    observed.push({ runId, run })
    if (run === previous) continue
    const now = Date.now()
    const coordinates = { repo: repo as Repo, runId, instanceId: run.state.instanceId ?? 'legacy' }
    const events = runTransitions(run, previous, runEnvelope(options.identity, coordinates, now))
    if (events.length)
      await options.outbox().append(events, now, { patterns, after: options.after })
    runs.set(dir, run)
  }
  return observed
}

function runObservations(
  scan: Scan,
  { repo, path }: FollowedRepo,
  runs: readonly ObservedRun[],
  { snapshot, protocol, now }: { snapshot: boolean; protocol: number | undefined; now: number },
) {
  const children = runs.flatMap(({ runId, run: { state } }) =>
    state.fanoutChild && runId === `${state.workflow.name}-${state.card}` ? [state] : [],
  )
  return runs.flatMap(({ runId, run }) => {
    const instanceId = run.state.instanceId ?? 'legacy'
    const data = protocol === 2 ? progress(run.workflow, run.state, children) : undefined
    const key = join(path, runId)
    const { parentRun } = run.state
    const value = data && JSON.stringify([instanceId, data, parentRun])
    if (!snapshot && scan.progress.get(key) === value) return []
    const envelope = runEnvelope(
      scan.options.identity,
      { repo: repo as Repo, runId, instanceId },
      now,
    )
    const events: SanitizedFleetEvent[] = []
    if (data && parentRun) events.push({ ...envelope, type: FLEET_V2_PARENT, data: { parentRun } })
    if (snapshot) {
      // Both snapshot schemas carry outcomes only. Replay actual waits before the snapshot
      // closes the cursor gap, using the same escalation rules as live transitions.
      const waits = runTransitions(run, undefined, envelope).filter(
        event => event.type === 'pair.fleet.v1.step.parked',
      )
      events.push(...waits, runSnapshot(run, envelope, data))
    } else if (data) {
      events.push({ ...envelope, type: FLEET_V2_PROGRESS, data })
    }
    return events.map(event => ({ key, value, event }))
  })
}

async function publishRunObservations(
  scan: Scan,
  repo: FollowedRepo,
  { runs, patterns }: { runs: readonly ObservedRun[]; patterns: readonly ProjectPattern[] },
  snapshotProtocol?: number,
): Promise<boolean> {
  const snapshot = snapshotProtocol !== undefined
  const protocol = snapshotProtocol ?? scan.options.protocol?.()
  if (!snapshot && protocol !== 2) return false

  const now = Date.now()
  const updates = runObservations(scan, repo, runs, { snapshot, protocol, now })
  if (!updates.length) return false
  const { outbox, after } = scan.options
  await outbox().append(
    updates.map(update => update.event),
    now,
    { patterns, after },
  )
  for (const { key, value } of updates) {
    if (value !== undefined) scan.progress.set(key, value)
  }
  return snapshot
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
    const previous = queue.ledgerPosition(file)
    const tail = await readLedgerTail(fs, file, ids.runId, previous)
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
      ledger: { file, previous, position: tail.position },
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

async function scanRepos(scan: Scan, protocol?: number) {
  let detail: string | undefined
  let activeRuns = 0
  let snapshotted = false
  for (const repo of scan.options.repos) {
    if (scan.stop.aborted) break
    try {
      const patterns = loadProjectPatterns(repo.path, scan.fs)
      const runs = await scanRuns(scan, repo, patterns)
      activeRuns += runs.filter(({ run }) => runStatus(run) === 'running').length
      await scanLedgers(scan, repo, patterns)
      if (!scan.stop.aborted) {
        const sent = await publishRunObservations(scan, repo, { runs, patterns }, protocol)
        snapshotted ||= sent
        await scan.options.observeLogs?.(repo, runs, patterns)
      }
    } catch (error) {
      detail ??= error instanceof Error ? error.message : 'Fleet projection could not read runs'
    }
  }
  scan.activeRuns = activeRuns
  scan.directories.prune()
  if (!scan.stop.aborted) await scan.options.report(detail).catch(() => undefined)
  return snapshotted
}

/** Watches live runs while the sender retries independently. Closing drains local writes. */
export function watchProjection(fs: FileSystemService, options: ProjectionOptions) {
  const controller = new AbortController()
  const directories = watchDirectories(fs, schedule)
  const scan: Scan = {
    fs,
    options,
    directories,
    runs: new Map(),
    progress: new Map(),
    stop: controller.signal,
    activeRuns: 0,
  }
  let pending = false
  let scheduled: ReturnType<typeof setTimeout> | undefined
  let scanning: Promise<boolean> | undefined

  function refresh(protocol?: number) {
    const next = (scanning ?? Promise.resolve()).then(() => scanRepos(scan, protocol))
    scanning = next
    return next.finally(() => {
      if (scanning !== next) return
      scanning = undefined
      if (pending) schedule()
    })
  }

  function schedule() {
    if (scan.stop.aborted) return
    pending = true
    if (scheduled || scanning) return
    scheduled = setTimeout(() => {
      scheduled = undefined
      pending = false
      void refresh()
    }, COALESCE_MS)
  }

  const fallback = setInterval(schedule, RESCAN_MS)
  schedule()
  const close = async () => {
    controller.abort()
    clearTimeout(scheduled)
    clearInterval(fallback)
    directories.close()
    await scanning
  }
  return Object.assign(close, { snapshot: refresh, activeRuns: () => scan.activeRuns })
}
