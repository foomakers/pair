import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { FileSystemService } from '@pair/content-ops'
import { readState, type RunStateFile } from '@pair/workflows'
import { pollRequest, type Connection } from '../connection'
import type { RunnerIdentity } from '../projection/mapper'
import type { FleetOutbox } from '../projection/outbox'
import type { FleetLogRequest } from '../protocol'
import { loadProjectPatterns, type ProjectPattern } from '../redaction/project-patterns'
import type { TrackedRepo } from '../runner/repos'
import { logEvents } from './events'
import { createLiveLogs } from './live'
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

async function resolveTranscript(
  fs: FileSystemService,
  request: FleetLogRequest,
  repo: TrackedRepo | undefined,
  patterns: readonly ProjectPattern[],
) {
  const execution = repo && (await findExecution(fs, request, repo))
  if (execution?.engine !== undefined && execution.engine !== 'claude') {
    return { chunks: [''], unavailable: 'engine-unsupported' } as const
  }
  const transcript =
    execution?.engine === 'claude' &&
    execution.sessionId &&
    (execution.state !== 'running' || !patterns.length)
      ? await readTranscript(fs, execution.sessionId, undefined, patterns)
      : undefined
  if (transcript === undefined) return { chunks: [''], unavailable: 'no-transcript' } as const
  return { chunks: transcript.chunks }
}

async function capture(fs: FileSystemService, options: LogsOptions, request: FleetLogRequest) {
  const followed = options.repos.filter(repo => repo.repo === request.repo)
  const repo = followed.length === 1 ? followed[0] : undefined
  const patterns = repo ? loadProjectPatterns(repo.path, fs) : []
  const transcript = await resolveTranscript(fs, request, repo, patterns)
  const now = Date.now()
  const events = logEvents(request, options.identity, now, {
    ...transcript,
    captureId: randomUUID(),
    requestId: request.id,
  })
  await options.outbox().append(events, now, { after: options.after, redactedLogOffset: 0 })
}

export function startLogRequests(
  fs: FileSystemService,
  connection: Connection,
  options: LogsOptions,
  stop: AbortSignal,
) {
  const controller = new AbortController()
  const signal = AbortSignal.any([stop, controller.signal])
  const live = createLiveLogs(fs, options)
  let operation = Promise.resolve()
  const serial = (work: () => Promise<void>) => {
    const next = operation.then(work)
    operation = next.catch(() => undefined)
    return next
  }
  const run = async () => {
    let wait = 0
    while (!signal.aborted) {
      try {
        const result = await pollRequest(connection, signal, wait)
        const supported = result !== 'unsupported'
        live.supported(supported)
        wait = supported ? 25 : 0
        if (!supported) await delay(30_000, undefined, { signal })
        else if (result) {
          await serial(async () => {
            await capture(fs, options, result)
            live.invalidate(result)
          })
        }
      } catch {
        // Logs never hold the main sender. Invalid patterns or inputs produce no transcript upload.
        await delay(1_000, undefined, { signal }).catch(() => undefined)
      }
    }
  }
  const done = run()
  return {
    observe: (...args: Parameters<typeof live.observe>) => serial(() => live.observe(...args)),
    async close() {
      controller.abort()
      await done
    },
  }
}
