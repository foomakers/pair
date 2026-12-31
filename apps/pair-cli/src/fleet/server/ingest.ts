import type { Pool, PoolClient } from 'pg'
import {
  FLEET_PROTOCOLS,
  FLEET_V2_RESYNC,
  FLEET_V2_SNAPSHOT,
  negotiate,
  validateBatch,
  type FleetAcknowledgement,
  type FleetEnvelope,
  type FleetEvent,
} from '../protocol'
import { unauthorized } from './auth'
import { inTransaction } from './db'
import { Refusal } from './http'
import { storeLogChunks } from './logs'
import { applyPresence, isHello, otherBootActive, presenceState, type Presence } from './presence'
import { updateRuns } from './run-store'

export interface IngestRequest {
  readonly runnerId: string
  readonly body: string
  readonly receivedAt: Date
}

interface Batch {
  readonly events: readonly FleetEvent[]
  readonly discarded: readonly (FleetEnvelope & { readonly type: string })[]
}

/** JSONB rejects NUL and lone surrogates; the UTF-8 round trip replaces the latter. */
function storable<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_, item: unknown) =>
      typeof item === 'string' ? Buffer.from(item).toString().replaceAll('\0', '\uFFFD') : item,
    ),
  ) as T
}

function parseBatch(body: string, runnerId: string): Batch {
  const result = validateBatch(body)
  if (result.status === 'invalid') {
    const { field, message, type, index } = result
    throw new Refusal(400, { error: 'invalid-batch', field, message, type, index })
  }
  const sent = storable(JSON.parse(body) as Batch['discarded'])
  if (sent.some(event => event.pairrunner !== runnerId)) {
    throw new Refusal(403, { error: 'runner-mismatch' })
  }
  const skipped = new Set(result.discardedSeqs)
  return {
    events: sent.filter(event => !skipped.has(event.pairseq)) as unknown as FleetEvent[],
    discarded: sent.filter(event => skipped.has(event.pairseq)),
  }
}

/** Serializes a runner's batches and catches a revocation that raced the request. */
async function lockRunner(client: PoolClient, runnerId: string): Promise<void> {
  const { rowCount } = await client.query(
    'SELECT 1 FROM runners WHERE runner_id = $1 AND revoked_at IS NULL FOR UPDATE',
    [runnerId],
  )
  if (rowCount === 0) throw unauthorized()
}

async function storeEvents(
  client: PoolClient,
  events: readonly FleetEvent[],
  receivedAt: Date,
): Promise<readonly FleetEvent[]> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO events (source, id, runner_id, seq, repo, run_id, instance_id, received_at, doc)
     SELECT e->>'source', e->>'id', e->>'pairrunner', (e->>'pairseq')::bigint,
            e->>'pairrepo', e->>'pairrun', e->>'pairinstance', $2, e
     FROM jsonb_array_elements($1::jsonb) e
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [
      JSON.stringify(
        events.map(event =>
          event.type === 'pair.fleet.v1.log.chunk' && event.data.captureId !== undefined
            ? { ...event, data: { ...event.data, text: '' } }
            : event,
        ),
      ),
      receivedAt,
    ],
  )
  const stored = new Set(rows.map(row => row.id))
  return events.filter(event => stored.has(event.id))
}

async function countDiscarded(
  client: PoolClient,
  discarded: Batch['discarded'],
  receivedAt: Date,
): Promise<void> {
  await client.query(
    `INSERT INTO rejected_types (runner_id, seq, type, received_at)
     SELECT e->>'pairrunner', (e->>'pairseq')::bigint, e->>'type', $2
     FROM jsonb_array_elements($1::jsonb) e
     ON CONFLICT DO NOTHING`,
    [JSON.stringify(discarded), receivedAt],
  )
}

async function updatePresence(
  client: PoolClient,
  { runnerId, receivedAt }: IngestRequest,
  events: readonly FleetEvent[],
): Promise<void> {
  const { rows } = await client.query<{ doc: Presence }>(
    'SELECT doc FROM presence WHERE runner_id = $1',
    [runnerId],
  )
  const stored = rows[0]?.doc
  // Earlier hellos in a replayed batch belong to processes that already ended.
  const latestHello = events.filter(isHello).at(-1)
  // Judged on the stored contact: a resent batch must not renew the boot it replaces.
  const offline = presenceState(stored, receivedAt) === 'offline'
  let presence = stored
  for (const event of events) {
    if (!offline && isHello(event) && otherBootActive(presence, event)) {
      if (event === latestHello) throw new Refusal(409, { error: 'boot-active' })
      continue
    }
    presence = applyPresence(presence, event, receivedAt)
  }
  if (presence === stored) return
  await client.query(
    `INSERT INTO presence (runner_id, doc) VALUES ($1, $2)
     ON CONFLICT (runner_id) DO UPDATE SET doc = excluded.doc`,
    [runnerId, presence],
  )
}

/**
 * Move the cursor over contiguous sequences. A snapshot or an empty resync closes earlier gaps
 * after the ordered outbox has sent the retained events.
 */
async function advanceCursor(client: PoolClient, runnerId: string): Promise<number> {
  const { rows } = await client.query<{ acked_seq: string }>(
    `WITH received AS (
       SELECT e.seq, e.doc->>'type' IN ('pair.fleet.v1.run.snapshot', $2, $3) AS resync
       FROM events e JOIN runners r USING (runner_id)
       WHERE e.runner_id = $1 AND e.seq > r.acked_seq
       UNION
       SELECT t.seq, false
       FROM rejected_types t JOIN runners r USING (runner_id)
       WHERE t.runner_id = $1 AND t.seq > r.acked_seq
     ), base AS (
       SELECT coalesce(
         (SELECT max(seq) FROM received WHERE resync),
         (SELECT acked_seq FROM runners WHERE runner_id = $1)
       ) AS seq
     ), ahead AS (
       SELECT received.seq, received.seq - dense_rank() OVER (ORDER BY received.seq) AS start
       FROM received, base WHERE received.seq > base.seq
     )
     UPDATE runners
     SET acked_seq = greatest(base.seq, (SELECT max(ahead.seq) FROM ahead WHERE start = base.seq))
     FROM base WHERE runner_id = $1
     RETURNING acked_seq`,
    [runnerId, FLEET_V2_SNAPSHOT, FLEET_V2_RESYNC],
  )
  return Number(rows[0]!.acked_seq)
}

function agreedProtocol(events: readonly FleetEvent[]): { protocol?: number } {
  const hello = events.filter(isHello).at(-1)
  if (hello === undefined) return {}
  const agreed = negotiate(hello.data.protocol, FLEET_PROTOCOLS)
  if ('error' in agreed) throw new Refusal(400, { ...agreed })
  return agreed
}

/** Store one runner batch atomically: a refusal or an error leaves nothing behind. */
export async function ingest(db: Pool, request: IngestRequest): Promise<FleetAcknowledgement> {
  const { runnerId, body, receivedAt } = request
  const { events, discarded } = parseBatch(body, runnerId)
  const agreed = agreedProtocol(events)
  return inTransaction(db, async client => {
    await lockRunner(client, runnerId)
    const added = await storeEvents(client, events, receivedAt)
    await countDiscarded(client, discarded, receivedAt)
    await updatePresence(client, request, added)
    await updateRuns(client, added)
    await storeLogChunks(client, added, receivedAt)
    return { ...agreed, ackedSeq: await advanceCursor(client, runnerId) }
  })
}
