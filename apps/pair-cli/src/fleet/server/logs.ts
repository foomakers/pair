import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Pool, PoolClient } from 'pg'
import { MAX_LOG_BYTES, type FleetEvent, type FleetLogUnavailable } from '../protocol'
import { Refusal, type Reply } from './http'
import { presenceState, type Presence } from './presence'
import type { StepProjection } from './projection'

const KEY = 'runner_id, repo, run_id, instance_id, step, attempt, round'
const MATCH =
  'runner_id=$1 AND repo=$2 AND run_id=$3 AND instance_id=$4 AND step=$5 AND attempt=$6 AND round=$7'
const KEYS = '$1,$2,$3,$4,$5,$6,$7'
const ACQUIRE_MS = 9_000
const CHECK_MS = 100
const TRUNCATED = '[TRUNCATED]\n'

type LogKey = readonly [
  runnerId: string,
  repo: string,
  runId: string,
  instanceId: string,
  step: string,
  attempt: number,
  round: number,
]
type Chunk = FleetEvent<'pair.fleet.v1.log.chunk'>

interface CachedLog {
  readonly acquired_at: Date
  readonly complete: boolean
  readonly text: string
}

function logNumber(value: string | null) {
  if (value === null || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Refusal(400, { error: 'invalid-execution' })
  return Number(value)
}

function execution(query: URLSearchParams) {
  if (!query.has('instance') && !query.has('attempt') && !query.has('round')) return
  const repo = query.get('repo')
  const instance = query.get('instance')
  const attempt = logNumber(query.get('attempt'))
  const round = query.has('round') ? logNumber(query.get('round')) : -1
  if (!repo || !instance || attempt < 1) throw new Refusal(400, { error: 'invalid-execution' })
  return { repo, instance, attempt, round }
}

function runIdentity(runKey: string) {
  const separator = runKey.indexOf(':')
  if (separator <= 0) throw new Refusal(404, { error: 'not-found' })
  return { runnerId: runKey.slice(0, separator), runId: runKey.slice(separator + 1) }
}

async function locate(db: Pool, runKey: string, step: string, query: URLSearchParams) {
  const { runnerId, runId } = runIdentity(runKey)
  const requested = execution(query)
  const { rows } = await db.query<{ repo: string; instance_id: string; doc: StepProjection }>(
    `SELECT repo, instance_id, doc FROM steps
     WHERE runner_id=$1 AND run_id=$2 AND step=$3 AND ($4::text IS NULL OR repo=$4)
     LIMIT 2`,
    [runnerId, runId, step, query.get('repo')],
  )
  const [row] = rows
  const latestAttempt = row?.doc.attempt ?? 1
  const latestRound = row?.doc.round ?? -1
  if (requested) {
    const { repo, instance, attempt, round } = requested
    const current =
      row?.instance_id === instance && latestAttempt === attempt && latestRound === round
    return { key: [runnerId, repo, runId, instance, step, attempt, round] as const, current }
  }
  if (rows.length !== 1) throw new Refusal(404, { error: 'not-found' })
  const key: LogKey = [
    runnerId,
    row!.repo,
    runId,
    row!.instance_id,
    step,
    latestAttempt,
    latestRound,
  ]
  return { key, current: true }
}

const cachedReply = (key: LogKey, log: CachedLog): Reply => ({
  status: 200,
  body: {
    status: log.complete ? 'available' : 'partial',
    runnerId: key[0],
    acquiredAt: log.acquired_at.toISOString(),
    text: log.text,
  },
})

const unavailable = (reason: 'offline' | FleetLogUnavailable): Reply => ({
  status: 200,
  body: { status: 'unavailable', reason },
})

async function observation(db: Pool, key: LogKey) {
  const { rows } = await db.query<{
    presence: Presence | null
    revoked_at: Date | null
    complete: boolean | null
    unavailable: FleetLogUnavailable | null
  }>(
    `SELECT p.doc AS presence, r.revoked_at, c.complete, q.unavailable
       FROM runners r LEFT JOIN presence p USING (runner_id)
       LEFT JOIN log_cache c ON c.${MATCH.replaceAll(' AND ', ' AND c.')}
       LEFT JOIN log_requests q ON q.${MATCH.replaceAll(' AND ', ' AND q.')} AND q.expires_at > clock_timestamp()
      WHERE r.runner_id=$1`,
    [...key],
  )
  return rows[0]
}

async function cache(db: Pool, key: LogKey): Promise<Reply | undefined> {
  const { rows } = await db.query<CachedLog>(
    `SELECT acquired_at, complete, text FROM log_cache WHERE ${MATCH}`,
    [...key],
  )
  if (rows[0]) return cachedReply(key, rows[0])
  return undefined
}

function online(value: Awaited<ReturnType<typeof observation>>, now: Date) {
  return value?.revoked_at === null && presenceState(value.presence ?? undefined, now) !== 'offline'
}

async function enqueue(db: Pool, key: LogKey) {
  await db.query(
    `INSERT INTO log_requests (${KEY}, id) VALUES (${KEYS}, $8)
     ON CONFLICT (${KEY}) DO UPDATE
     SET id=excluded.id, expires_at=excluded.expires_at, claimed=false, unavailable=NULL
     WHERE log_requests.expires_at <= clock_timestamp() OR log_requests.unavailable IS NOT NULL`,
    [...key, randomUUID()],
  )
}

async function waitFor(ms: number, stop: AbortSignal): Promise<void> {
  await delay(ms, undefined, { signal: stop }).catch(error => {
    if (!stop.aborted) throw error
  })
}

async function knownLog(db: Pool, key: LogKey, now: Date, queued: boolean) {
  const current = await observation(db, key)
  if (!online(current, now)) {
    if (queued) await db.query(`DELETE FROM log_requests WHERE ${MATCH}`, [...key])
    return (await cache(db, key)) ?? unavailable('offline')
  }
  if (current?.complete) return cache(db, key)
  if (queued && current?.unavailable) return unavailable(current.unavailable)
  return undefined
}

export async function readStepLog(
  db: Pool,
  runKey: string,
  step: string,
  { now, stop, query }: { now: () => Date; stop: AbortSignal; query: URLSearchParams },
): Promise<Reply> {
  const { key, current } = await locate(db, runKey, step, query)
  if (!current) return (await cache(db, key)) ?? unavailable('no-transcript')
  const known = await knownLog(db, key, now(), false)
  if (known) return known
  await enqueue(db, key)
  const end = performance.now() + ACQUIRE_MS
  while (!stop.aborted && performance.now() < end) {
    const reply = await knownLog(db, key, now(), true)
    if (reply) return reply
    await waitFor(CHECK_MS, stop)
  }
  return (await cache(db, key)) ?? unavailable('no-transcript')
}

export async function pollLogRequest(
  db: Pool,
  runnerId: string,
  wait: number,
  stop: AbortSignal,
): Promise<Reply> {
  const end = performance.now() + wait * 1_000
  do {
    const { rows } = await db.query(
      `UPDATE log_requests SET claimed=true WHERE id=(
        SELECT q.id FROM log_requests q JOIN runners r USING (runner_id)
        WHERE q.runner_id=$1 AND r.revoked_at IS NULL AND NOT q.claimed
          AND q.expires_at > clock_timestamp()
        ORDER BY q.expires_at LIMIT 1 FOR UPDATE OF q SKIP LOCKED
      )
      RETURNING id::text, repo, run_id AS "runId", instance_id AS "instanceId", step,
                attempt::float8, NULLIF(round, -1)::float8 AS round`,
      [runnerId],
    )
    const row = rows[0]
    if (row) {
      const { round, ...request } = row
      return {
        status: 200,
        body: { request: { ...request, type: 'log.request', ...(round !== null && { round }) } },
      }
    }
    if (performance.now() >= end || stop.aborted) break
    await waitFor(CHECK_MS, stop)
  } while (!stop.aborted)
  return { status: 204, body: {} }
}

function tail(text: string): string {
  const bytes = Buffer.from(text)
  if (bytes.length <= MAX_LOG_BYTES) return text
  let offset = bytes.length - MAX_LOG_BYTES + TRUNCATED.length
  while ((bytes[offset]! & 0xc0) === 0x80) offset++
  return TRUNCATED + bytes.subarray(offset).toString()
}

async function matchesRequest(client: PoolClient, key: LogKey, data: Chunk['data']) {
  if (data.requestId === undefined) return data.unavailable === undefined
  const result = await client.query(
    `SELECT 1 FROM log_requests WHERE ${MATCH} AND id::text=$8 AND claimed
     AND expires_at > clock_timestamp() AND unavailable IS NULL FOR UPDATE`,
    [...key, data.requestId],
  )
  return result.rowCount !== 0
}

async function storeText(client: PoolClient, key: LogKey, event: Chunk, receivedAt: Date) {
  const {
    pairseq,
    data: { captureId, offset, final, text },
  } = event
  const { rows } = await client.query<{
    capture_id: string
    next_offset: string
    seq: string
    text: string
  }>(`SELECT capture_id, next_offset, seq, text FROM log_cache WHERE ${MATCH}`, [...key])
  const existing = rows[0]
  if (existing && pairseq <= Number(existing.seq)) return
  if (
    offset !== 0 &&
    (existing?.capture_id !== captureId || offset !== Number(existing?.next_offset))
  )
    return
  const next = tail((offset === 0 ? '' : existing!.text) + text)
  await client.query(
    `INSERT INTO log_cache (${KEY}, capture_id, next_offset, seq, complete, acquired_at, text)
     VALUES (${KEYS},$8,$9,$10,$11,$12,$13)
     ON CONFLICT (${KEY}) DO UPDATE SET capture_id=excluded.capture_id, next_offset=excluded.next_offset,
       seq=excluded.seq, complete=excluded.complete, acquired_at=excluded.acquired_at, text=excluded.text`,
    [...key, captureId, offset + Buffer.byteLength(text), pairseq, final, receivedAt, next],
  )
}

async function storeChunk(client: PoolClient, event: Chunk, receivedAt: Date) {
  const { pairrunner, pairrepo, pairrun, pairinstance, data } = event
  const { step, attempt, round, captureId, offset, final, text, unavailable: reason } = data
  if (!captureId || (reason && (!final || text !== '' || offset !== 0))) return
  const key: LogKey = [pairrunner, pairrepo, pairrun, pairinstance, step, attempt, round ?? -1]
  const { rowCount } = await client.query(
    `SELECT 1 FROM steps WHERE runner_id=$1 AND repo=$2 AND run_id=$3 AND instance_id=$4 AND step=$5`,
    key.slice(0, 5),
  )
  if (rowCount === 0 || !(await matchesRequest(client, key, data))) return
  if (reason) {
    await client.query('UPDATE log_requests SET unavailable=$2 WHERE id::text=$1', [
      data.requestId,
      reason,
    ])
    return
  }
  await storeText(client, key, event, receivedAt)
}

export async function storeLogChunks(
  client: PoolClient,
  added: readonly FleetEvent[],
  receivedAt: Date,
) {
  for (const event of added) {
    if (event.type === 'pair.fleet.v1.log.chunk') await storeChunk(client, event, receivedAt)
  }
}
