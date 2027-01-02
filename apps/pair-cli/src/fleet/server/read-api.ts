import type { IncomingMessage } from 'http'
import type { Pool } from 'pg'
import { FLEET_PROTOCOLS, negotiate } from '../protocol'
import { FLEET_REPO_PATTERN } from '../protocol/schemas'
import { GRANTS } from './grants/can'
import { loadPolicy, repoKeys } from './grants/store'
import { Refusal, type Operator, type Reply } from './http'
import { presenceState, type Presence } from './presence'
import { progressOf, type RunProjection } from './projection'
import { runDetail } from './run-detail'
import { loadHistory, loadRuns } from './run-store'

const LOOPBACK_PEER = /^(?:::1|(?:::ffff:)?127(?:\.\d{1,3}){3})$/i
const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i
const OPERATOR_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i
const FORWARDING_HEADER = /^(?:forwarded|via|x-real-ip|x-forwarded-.+)$/

export const isLoopbackHost = (host: string): boolean => LOOPBACK_HOST.test(host)

/**
 * Local operators have no login. A reverse proxy also connects from loopback:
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
    parentSeq: undefined,
    runKey: runKey(run),
    progress: progressOf(run),
    steps: Object.values(run.steps),
  }
}

export async function listRuns(db: Pool, repo: string): Promise<Reply> {
  const { unsupported } = await machinesFor(db, repo, new Date())
  const projections = await loadRuns(db, { repo })
  const { rows } = await db.query<{
    key: string
    instance_id: string
    measured: number
    estimated: number
    unknown: number
  }>(
    `${tokenUsage}
     SELECT runner_id || ':' || run_id AS key, instance_id, ${tokenTotals}
     FROM usage JOIN runs USING (repo, runner_id, run_id, instance_id)
     CROSS JOIN LATERAL jsonb_each(tokens)
     WHERE revision = 1
     GROUP BY runner_id, run_id, instance_id`,
    [repo, [...unsupported]],
  )
  const usage = new Map(
    rows.map(({ key, instance_id, ...tokens }) => [key, { instance_id, tokens }]),
  )
  const runs = projections
    .filter(run => !unsupported.has(run.runnerId))
    .map(run => {
      const totals = usage.get(runKey(run))
      return {
        ...runView(run),
        tokens: totals?.instance_id === run.instanceId ? totals.tokens : undefined,
      }
    })
  return { status: 200, body: { runs } }
}

async function parentKey(db: Pool, { repo, runnerId, parentRun }: RunProjection) {
  if (!parentRun) return null
  const parents = await loadRuns(db, { repo, runId: parentRun })
  const parent =
    parents.find(run => run.runnerId === runnerId) ??
    (parents.length === 1 ? parents[0] : undefined)
  return parent ? runKey(parent) : null
}

export async function readRun(
  db: Pool,
  repo: string,
  key: string,
  instance: string | null,
): Promise<Reply> {
  const [runnerId, ...runId] = key.split(':')
  const [current] = await loadRuns(db, { repo, runnerId: runnerId!, runId: runId.join(':') })
  if (current === undefined) throw new Refusal(404, { error: 'not-found' })
  const { run, events, instances } = await loadHistory(db, current, instance ?? current.instanceId)
  if (run === undefined) throw new Refusal(404, { error: 'not-found' })
  const detail = {
    ...runView(run),
    ...runDetail(run, events),
    instances,
    parentKey: await parentKey(db, run),
  }
  return { status: 200, body: { run: detail } }
}

const hubObservation = (now: Date) => ({
  protocol: 1,
  source: 'pair-hub',
  observedAt: now.toISOString(),
})

export async function listRepos(db: Pool, now: Date, user: Operator): Promise<Reply> {
  const { allowedRepos, can } = await loadPolicy(db, user)
  const repos = allowedRepos(user, await repoKeys(db, 'observed'))
  const permissions = Object.fromEntries(
    repos.map(repo => [repo, GRANTS.filter(grant => can(user, repo, grant))]),
  )
  return { status: 200, body: { ...hubObservation(now), repos, permissions } }
}

async function machinesFor(db: Pool, repo: string, now: Date) {
  const { rows } = await db.query<{ runner_id: string; doc: Presence }>(
    'SELECT runner_id, doc FROM presence ORDER BY runner_id',
  )
  const unsupported = new Set<string>()
  const machines = []
  for (const { runner_id: runnerId, doc } of rows) {
    const agreed = negotiate(doc.protocol ?? [], FLEET_PROTOCOLS)
    if ('error' in agreed) unsupported.add(runnerId)
    if (!doc.repos?.includes(repo)) continue
    machines.push({
      runnerId,
      protocol: 'protocol' in agreed ? agreed.protocol : 'unsupported',
      state: presenceState(doc, now),
      lastContact: doc.lastContact,
      observedAt: doc.observedAt,
      source: doc.source,
      slots: doc.slots,
      engines: doc.engines,
      cliVersion: doc.cliVersion,
    })
  }
  return { machines, unsupported }
}

function runIdentity(run: RunProjection) {
  const { runnerId, repo, runId, card } = run
  return { runnerId, repo, runId, card, runKey: runKey(run), workflow: run.workflow?.name }
}

function activity(projections: readonly RunProjection[]) {
  const runs = projections
    .filter(run => run.state === 'running')
    .map(run => ({
      ...runIdentity(run),
      state: run.state,
      observedAt: run.observedAt,
      source: run.source,
      startedAt: run.startedAt,
      progress: progressOf(run),
    }))
  const attention = projections
    .flatMap(run =>
      Object.values(run.steps).flatMap(({ step, state, parkedAt, source }) =>
        parkedAt ? [{ ...runIdentity(run), step, state, observedAt: parkedAt, source }] : [],
      ),
    )
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt))
  return { runs, attention }
}

// Run totals repeat step and supervisor usage. Count missing components separately.
const tokenUsage = `WITH usage AS (
       SELECT repo, runner_id, run_id, instance_id, doc->'data'->'tokens' AS tokens,
              -- Supervisor rows have no execution timestamp. Use the runner observation.
              coalesce(doc->'data'->>'startedAt', doc->>'time')::timestamptz AS used_at,
              row_number() OVER (
                PARTITION BY runner_id, run_id, instance_id,
                             doc->'data'->>'step', doc->'data'->>'round', doc->'data'->>'attempt',
                             CASE WHEN doc->'data'->>'type' = 'supervisor' THEN id END
                ORDER BY seq DESC
              ) AS revision
       FROM events
       WHERE repo = $1 AND runner_id <> ALL($2::text[])
         AND doc->>'type' = 'pair.fleet.v1.telemetry.row'
         AND doc->'data'->>'type' IN ('step', 'supervisor')
     )`
const tokenTotals = `
            coalesce(sum((value->>'value')::float8) FILTER (WHERE value->>'source' = 'measured'), 0) AS measured,
            coalesce(sum((value->>'value')::float8) FILTER (WHERE value->>'source' = 'estimated'), 0) AS estimated,
            (count(*) FILTER (WHERE value->>'source' = 'unknown'))::int AS unknown`

async function tokenBuckets(
  db: Pool,
  repo: string,
  unsupported: ReadonlySet<string>,
  { period, now }: { period: 'day' | 'week'; now: Date },
) {
  const start = new Date(now)
  start.setUTCHours(0, 0, 0, 0)
  if (period === 'week') start.setUTCDate(start.getUTCDate() - 6)
  const { rows } = await db.query(
    `${tokenUsage}
     SELECT date_trunc($3, used_at, 'UTC') AS start, ${tokenTotals}
     FROM usage CROSS JOIN LATERAL jsonb_each(tokens)
     WHERE revision = 1
       AND used_at BETWEEN $4 AND $5
     GROUP BY start ORDER BY start`,
    [repo, [...unsupported], period === 'day' ? 'hour' : 'day', start, now],
  )
  return rows
}

export async function readOverview(
  db: Pool,
  repo: string,
  period: string | null,
  now: Date,
): Promise<Reply> {
  if (!new RegExp(FLEET_REPO_PATTERN).test(repo)) throw new Refusal(400, { error: 'invalid-repo' })
  if (period !== 'day' && period !== 'week') throw new Refusal(400, { error: 'invalid-period' })
  const { machines, unsupported } = await machinesFor(db, repo, now)
  const projections = await loadRuns(db, { repo, states: ['running', 'parked'] })
  const scoped = projections.filter(run => !unsupported.has(run.runnerId))
  const tokens = await tokenBuckets(db, repo, unsupported, { period, now })
  return {
    status: 200,
    body: { ...hubObservation(now), repo, machines, ...activity(scoped), tokens },
  }
}
