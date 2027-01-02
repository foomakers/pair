import type { Pool, PoolClient } from 'pg'
import type { FleetEvent } from '../protocol'
import { project, type RunProjection, type StepProjection } from './projection'

interface RunFilter {
  readonly repo: string
  readonly runnerId?: string
  readonly runId?: string
  readonly states?: readonly RunProjection['state'][]
}

/** Runs of a repository, most recently observed first. */
export async function loadRuns(
  db: Pool | PoolClient,
  { repo, runnerId, runId, states }: RunFilter,
): Promise<readonly RunProjection[]> {
  const { rows } = await db.query<{
    doc: Omit<RunProjection, 'steps'>
    steps: readonly StepProjection[]
  }>(
    `SELECT r.doc, coalesce(jsonb_agg(s.doc ORDER BY s.position) FILTER (WHERE s.step IS NOT NULL), '[]') AS steps
     FROM runs r LEFT JOIN steps s USING (runner_id, repo, run_id)
     WHERE r.repo = $1 AND ($2::text IS NULL OR r.runner_id = $2) AND ($3::text IS NULL OR r.run_id = $3)
       AND ($4::text[] IS NULL OR r.doc->>'state' = ANY($4))
     GROUP BY r.runner_id, r.repo, r.run_id
     ORDER BY r.doc->>'observedAt' DESC, r.runner_id, r.run_id`,
    [repo, runnerId ?? null, runId ?? null, states ?? null],
  )
  return rows.map(({ doc, steps }) => ({
    ...doc,
    steps: Object.fromEntries(steps.map(step => [step.step, step])),
  }))
}

async function saveRun(client: PoolClient, { steps, ...run }: RunProjection): Promise<void> {
  const key = [run.runnerId, run.repo, run.runId]
  await client.query(
    `INSERT INTO runs (runner_id, repo, run_id, instance_id, seq, doc)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (runner_id, repo, run_id) DO UPDATE
     SET instance_id = excluded.instance_id, seq = excluded.seq, doc = excluded.doc`,
    [...key, run.instanceId, run.seq, run],
  )
  await client.query('DELETE FROM steps WHERE runner_id = $1 AND repo = $2 AND run_id = $3', key)
  await client.query(
    `INSERT INTO steps (runner_id, repo, run_id, step, instance_id, seq, position, doc)
     SELECT $1, $2, $3, s->>'step', $4, (s->>'seq')::bigint, position, s
     FROM jsonb_array_elements($5::jsonb) WITH ORDINALITY AS t(s, position)`,
    [...key, run.instanceId, JSON.stringify(Object.values(steps))],
  )
}

/** The runs table holds only the current instance. Earlier histories expire with their events. */
export async function loadHistory(db: Pool, current: RunProjection, instanceId: string) {
  const key = [current.repo, current.runnerId, current.runId]
  const { rows: instances } = await db.query<{ instance_id: string }>(
    `SELECT instance_id FROM events
     WHERE repo = $1 AND runner_id = $2 AND run_id = $3
       AND doc->>'type' NOT IN ('pair.fleet.v1.log.chunk', 'pair.fleet.v1.telemetry.row')
     GROUP BY instance_id ORDER BY min(seq)`,
    key,
  )
  const { rows } = await db.query<{ doc: FleetEvent }>(
    `SELECT doc FROM events
     WHERE repo = $1 AND runner_id = $2 AND run_id = $3 AND instance_id = $4
       AND doc->>'type' <> 'pair.fleet.v1.log.chunk' ORDER BY seq`,
    [...key, instanceId],
  )
  const events = rows.map(row => row.doc)
  const run =
    current.instanceId === instanceId
      ? current
      : events.reduce<RunProjection | undefined>(project, undefined)
  const ids = new Set(instances.map(row => row.instance_id))
  ids.add(current.instanceId)
  return { run, events, instances: [...ids] }
}

/** Fold a runner's new events into the runs they belong to. */
export async function updateRuns(client: PoolClient, events: readonly FleetEvent[]): Promise<void> {
  const byRun = new Map<string, FleetEvent[]>()
  for (const event of events) {
    if (event.pairrun === '') continue
    const key = JSON.stringify([event.pairrepo, event.pairrun])
    byRun.set(key, [...(byRun.get(key) ?? []), event])
  }
  for (const group of byRun.values()) {
    const { pairrunner: runnerId, pairrepo: repo, pairrun: runId } = group[0]!
    const [stored] = await loadRuns(client, { repo, runnerId, runId })
    const run = group.reduce(project, stored)
    if (run !== undefined && run !== stored) await saveRun(client, run)
  }
}
