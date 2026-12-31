import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import type { RunStateFile } from '@pair/workflows'
import type { FleetOutbox } from '../projection/outbox'
import type { RunnerIdentity } from '../projection/mapper'
import { isRecord } from '../protocol/validate'
import type { ProjectPattern } from '../redaction/project-patterns'
import type { TrackedRepo } from '../runner/repos'
import { activeSession } from './active-session'
import { logEvents, logKey, type LogExecution } from './events'
import { readTranscript, type TranscriptPosition } from './transcript'

type ObservedRun = { readonly runId: string; readonly run: { readonly state: RunStateFile } }

interface PublishedCursor {
  readonly position: TranscriptPosition
  readonly captureId: string
  readonly offset: number
  readonly settled: boolean
}

type Cursor = PublishedCursor | 'deferred'

interface RepoCapture {
  readonly since: number
  readonly cursors: Map<string, Cursor>
}

function liveEnabled(fs: FileSystemService, repo: TrackedRepo): boolean {
  try {
    const settings: unknown = JSON.parse(
      fs.readFileSync(join(repo.path, '.pair/fleet/settings.json')),
    )
    return isRecord(settings) && settings['live'] === true
  } catch {
    return false
  }
}

interface LiveOptions {
  readonly identity: RunnerIdentity
  readonly outbox: () => FleetOutbox
  readonly after: number
}

interface LiveStep extends LogExecution {
  readonly sessionId: string
  readonly running: boolean
  readonly observedSinceStart: boolean
}

function stepsOf(
  fs: FileSystemService,
  repo: TrackedRepo,
  { runId, run: { state } }: ObservedRun,
  since: number,
): LiveStep[] {
  const repoName = repo.repo as LogExecution['repo']
  const dir = join(fs.realpathSync(repo.path), '.pair/working/runs', runId)
  return Object.entries(state.steps).flatMap(([step, execution]) => {
    const running = execution.state === 'running'
    const sessionId = running
      ? activeSession(fs, dir, { state, step })
      : execution.engine === 'claude'
        ? execution.sessionId
        : undefined
    if (!sessionId) return []
    return [
      {
        repo: repoName,
        runId,
        instanceId: state.instanceId ?? 'legacy',
        step,
        attempt: execution.executions ?? 1,
        round: execution.round,
        sessionId,
        running,
        observedSinceStart:
          !running && activeSession(fs, dir, { state, step, since }) === sessionId,
      },
    ]
  })
}

function shouldCapture(step: LiveStep, previous?: Cursor) {
  return step.running || previous !== undefined || step.observedSinceStart
}

async function appendStep(
  fs: FileSystemService,
  options: LiveOptions,
  step: LiveStep,
  { previous, patterns }: { previous: Cursor | undefined; patterns: readonly ProjectPattern[] },
): Promise<Cursor | undefined> {
  const published = previous === 'deferred' ? undefined : previous
  if (published?.settled) return published
  if (!shouldCapture(step, previous)) return undefined
  // A project regex can depend on text anywhere later in the session.
  if (step.running && patterns.length) return 'deferred'
  const transcript = await readTranscript(fs, step.sessionId, published?.position, patterns)
  return transcript && publishStep(options, step, transcript, published)
}

async function publishStep(
  options: LiveOptions,
  step: LiveStep,
  { chunks, position, reset }: NonNullable<Awaited<ReturnType<typeof readTranscript>>>,
  previous?: PublishedCursor,
): Promise<PublishedCursor> {
  const captureId = reset ? randomUUID() : previous!.captureId
  const offset = reset ? 0 : previous!.offset
  const settled = !step.running
  if (!reset && chunks.length === 0) return { captureId, offset, position, settled }
  const now = Date.now()
  const events = logEvents(step, options.identity, now, { chunks, captureId })
  const sent = await options.outbox().append(events, now, {
    after: options.after,
    redactedLogOffset: offset,
  })
  const end = sent.at(-1)
  const next =
    end?.type === 'pair.fleet.v1.log.chunk'
      ? end.data.offset + Buffer.byteLength(end.data.text)
      : offset
  return { position, captureId, offset: next, settled }
}

export function createLiveLogs(fs: FileSystemService, options: LiveOptions) {
  let supported = false
  const started = Date.now()
  const byRepo = new Map<string, RepoCapture>()
  return {
    supported(value: boolean) {
      supported = value
      if (!value) byRepo.clear()
    },
    invalidate(step: LogExecution) {
      for (const { cursors } of byRepo.values()) cursors.delete(logKey(step))
    },
    async observe(
      repo: TrackedRepo,
      runs: readonly ObservedRun[],
      patterns: readonly ProjectPattern[],
    ) {
      const previous = byRepo.get(repo.path)
      const cursors = new Map<string, Cursor>()
      if (!supported || !liveEnabled(fs, repo)) {
        byRepo.set(repo.path, { since: Date.now(), cursors })
        return
      }
      const since = previous?.since ?? started
      for (const step of runs.flatMap(run => stepsOf(fs, repo, run, since))) {
        const key = logKey(step)
        const next = await appendStep(fs, options, step, {
          previous: previous?.cursors.get(key),
          patterns,
        })
        if (next) cursors.set(key, next)
      }
      byRepo.set(repo.path, { since, cursors })
    },
  }
}
