import type { IncomingMessage } from 'http'
import type { Pool } from 'pg'
import { Refusal, type Reply } from './http'
import { presenceState, type Presence } from './presence'
import { progressOf, type RunProjection } from './projection'
import { loadRuns } from './run-store'

const LOOPBACK_PEER = /^(?:::1|(?:::ffff:)?127(?:\.\d{1,3}){3})$/i
const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i
const OPERATOR_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i
const FORWARDING_HEADER = /^(?:forwarded|via|x-real-ip|x-forwarded-.+)$/

export const isLoopbackHost = (host: string): boolean => LOOPBACK_HOST.test(host)

/**
 * Reads have no login, so they stay on this machine. A reverse proxy also connects from loopback:
 * its forwarding headers give it away. The Host check stops DNS rebinding from a browser.
 */
export function requireLocal(request: IncomingMessage): void {
  const local =
    LOOPBACK_PEER.test(request.socket.remoteAddress ?? '') &&
    OPERATOR_HOST.test(request.headers.host ?? '') &&
    !Object.keys(request.headers).some(name => FORWARDING_HEADER.test(name))
  if (!local) throw new Refusal(403, { error: 'loopback-only' })
}

export async function listRunners(db: Pool, now: Date): Promise<Reply> {
  const { rows } = await db.query<{ runner_id: string; doc: Presence | null }>(
    'SELECT runner_id, doc FROM runners LEFT JOIN presence USING (runner_id) ORDER BY runner_id',
  )
  const runners = rows.map(({ runner_id: runnerId, doc }) => ({
    lastContact: null,
    ...doc,
    runnerId,
    state: presenceState(doc ?? undefined, now),
  }))
  return { status: 200, body: { runners } }
}

const runKey = (run: RunProjection) => `${run.runnerId}:${run.runId}`

function runView(run: RunProjection) {
  return {
    ...run,
    snapshotSeq: undefined,
    progressSeq: undefined,
    runKey: runKey(run),
    progress: progressOf(run),
    steps: Object.values(run.steps),
  }
}

export async function listRuns(db: Pool, repo: string): Promise<Reply> {
  return { status: 200, body: { runs: (await loadRuns(db, { repo })).map(runView) } }
}

export async function readRun(db: Pool, repo: string, key: string): Promise<Reply> {
  const [runnerId, ...runId] = key.split(':')
  const [run] = await loadRuns(db, { repo, runnerId: runnerId!, runId: runId.join(':') })
  if (run === undefined) throw new Refusal(404, { error: 'not-found' })
  return { status: 200, body: { run: runView(run) } }
}
