import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { FileSystemService } from '@pair/content-ops'
import { readState, type RunStateFile } from '@pair/workflows'
import { pollRequest, type Connection } from '../connection'
import { runEnvelope, type RunnerIdentity } from '../projection/mapper'
import type { FleetOutbox } from '../projection/outbox'
import type { FleetLogRequest, FleetLogUnavailable } from '../protocol'
import { loadProjectPatterns } from '../redaction/project-patterns'
import type { TrackedRepo } from '../runner/repos'
import { readTranscript } from './transcript'

interface LogsOptions {
  readonly repos: readonly TrackedRepo[]
  readonly identity: RunnerIdentity
  readonly outbox: () => FleetOutbox
  readonly after: number
}

function executionOf(state: RunStateFile, request: FleetLogRequest) {
  if ((state.instanceId ?? 'legacy') !== request.instanceId) return undefined
  if (!Object.hasOwn(state.steps, request.step)) return undefined
  const execution = state.steps[request.step]
  if ((execution?.executions ?? 1) === request.attempt && execution?.round === request.round)
    return execution
  return undefined
}

async function findExecution(fs: FileSystemService, request: FleetLogRequest, repo: TrackedRepo) {
  const { runId } = request
  if (!/^[\w][\w.-]*$/.test(runId)) return undefined
  try {
    const root = await fs.realpath(repo.path)
    const dir = join(root, '.pair/working/runs', runId)
    if ((await fs.realpath(join(dir, 'state.json'))) !== join(dir, 'state.json')) return undefined
    const state = readState({ dir, files: fs })
    return state && executionOf(state, request)
  } catch {
    return undefined
  }
}

function chunkEvents(
  request: FleetLogRequest,
  identity: RunnerIdentity,
  now: number,
  { chunks, unavailable }: { chunks: readonly string[]; unavailable?: FleetLogUnavailable },
) {
  const { id: requestId, step, attempt, round } = request
  const captureId = randomUUID()
  return chunks.map((text, index) => ({
    ...runEnvelope(identity, request, now),
    type: 'pair.fleet.v1.log.chunk',
    data: {
      step,
      attempt,
      ...(round !== undefined && { round }),
      captureId,
      requestId,
      offset: 0,
      final: index === chunks.length - 1,
      text,
      ...(unavailable && { unavailable }),
    },
  }))
}

async function resolveTranscript(
  fs: FileSystemService,
  request: FleetLogRequest,
  repo?: TrackedRepo,
) {
  const execution = repo && (await findExecution(fs, request, repo))
  if (execution?.engine !== undefined && execution.engine !== 'claude') {
    return { chunks: [''], unavailable: 'engine-unsupported' } as const
  }
  const chunks =
    execution?.engine === 'claude' && execution.sessionId
      ? await readTranscript(fs, execution.sessionId)
      : undefined
  if (chunks === undefined) return { chunks: [''], unavailable: 'no-transcript' } as const
  return { chunks: chunks.length ? chunks : [''] }
}

async function capture(fs: FileSystemService, options: LogsOptions, request: FleetLogRequest) {
  const followed = options.repos.filter(repo => repo.repo === request.repo)
  const repo = followed.length === 1 ? followed[0] : undefined
  const transcript = await resolveTranscript(fs, request, repo)
  const now = Date.now()
  const events = chunkEvents(request, options.identity, now, transcript)
  const patterns = repo ? loadProjectPatterns(repo.path, fs) : []
  await options.outbox().append(events, now, { after: options.after, patterns, logOffset: 0 })
}

export function startLogRequests(
  fs: FileSystemService,
  connection: Connection,
  options: LogsOptions,
  stop: AbortSignal,
) {
  const controller = new AbortController()
  const signal = AbortSignal.any([stop, controller.signal])
  const run = async () => {
    while (!signal.aborted) {
      try {
        const result = await pollRequest(connection, signal)
        if (result === 'unsupported') {
          await delay(30_000, undefined, { signal })
        } else if (result) {
          await capture(fs, options, result)
        }
      } catch {
        // Logs never hold the main sender. Invalid patterns or inputs produce no transcript upload.
        await delay(1_000, undefined, { signal }).catch(() => undefined)
      }
    }
  }
  const done = run()
  return async () => {
    controller.abort()
    await done
  }
}
