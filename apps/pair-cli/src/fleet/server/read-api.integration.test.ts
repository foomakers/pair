import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { request } from 'node:http'
import { networkInterfaces } from 'node:os'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import type { Pool } from 'pg'
import { fileSystemService, InMemoryFileSystemService } from '@pair/content-ops'
import { next, record, start } from '@pair/workflows'
import { openOutbox } from '../projection/outbox'
import { watchProjection } from '../projection/watcher'
import { FLEET_EXAMPLES, type FleetLogRequest } from '../protocol'
import { hashCredential } from './auth'
import { migrate, openDatabase } from './db'
import { purgeEvents } from './retention'
import { createFleetServer } from './server'
import { createTestDatabase, FLEET_TEST_DB } from '../../test-utils/fleet-db'

type Doc = Record<string, unknown>
type Name = keyof typeof FLEET_EXAMPLES extends `pair.fleet.v1.${infer N}` ? N : never

const T0 = new Date('2026-12-22T15:00:00.000Z')
const plus = (ms: number) => new Date(T0.getTime() + ms)
const REPO = 'foomakers%2Fpair'
const LAN = Object.values(networkInterfaces())
  .flat()
  .find(i => i?.family === 'IPv4' && !i.internal)?.address

const ev = (name: Name, seq: number, runner = 'rnr_example', over: Doc = {}): Doc => ({
  ...FLEET_EXAMPLES[`pair.fleet.v1.${name}`],
  id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
  pairseq: seq,
  pairrunner: runner,
  source: `pair-runner/${runner}`,
  ...over,
})
const snapshot = (seq: number, runner: string, steps: { step: string; state: string }[]) =>
  ev('run.snapshot', seq, runner, {
    data: { ...FLEET_EXAMPLES['pair.fleet.v1.run.snapshot'].data, steps },
  })

// #882 T-5: presence and loopback reads (AC5, AC6; ADR-046 Presence, Network)
describe.skipIf(!FLEET_TEST_DB)('read API', () => {
  let drop: () => Promise<void>
  let db: Pool
  let server: Server
  let base: string
  let clock = T0

  const post = (batch: unknown[], cred: string) =>
    fetch(`${base}/v1/events`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cred}` },
      body: JSON.stringify(batch),
    })
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { headers })
  const json = async (path: string) =>
    (await get(path)).json() as Promise<{
      runners: Doc[]
      runs: Doc[]
      run: { steps: Doc[] }
    }>
  const listen = (s: Server, host: string) =>
    new Promise<number>(r => s.listen(0, host, () => r((s.address() as AddressInfo).port)))

  beforeAll(async () => {
    const created = await createTestDatabase()
    drop = created.drop
    db = openDatabase(created.url)
    await migrate(db, fileSystemService)
    server = createFleetServer({ db, now: () => clock })
    base = `http://127.0.0.1:${await listen(server, '127.0.0.1')}`
  })
  afterAll(async () => {
    await new Promise(r => server.close(r))
    await db.end()
    await drop()
  })
  beforeEach(async () => {
    clock = T0
    await db.query('TRUNCATE rejected_types, events, presence, steps, runs, runners CASCADE')
    await db.query(
      `INSERT INTO runners (runner_id, credential_hash) VALUES ('rnr_example', $1), ('rnr_other', $2), ('rnr_never', $3)`,
      [hashCredential('c1'), hashCredential('c2'), hashCredential('c3')],
    )
  })

  it('runner state follows the hub clock; a runner never seen is offline with null lastContact', async () => {
    await post([ev('runner.hello', 1)], 'c1')
    const states = async () => {
      const { runners } = await json('/v1/runners')
      return Object.fromEntries(
        runners.map((r: Doc) => [r['runnerId'], [r['state'], r['lastContact']]]),
      )
    }
    const seen = T0.toISOString()
    expect(await states()).toMatchObject({
      rnr_example: ['online', seen],
      rnr_never: ['offline', null],
    })
    clock = plus(61_000)
    expect((await states())['rnr_example']).toEqual(['stale', seen])
    clock = plus(181_000)
    expect((await states())['rnr_example']).toEqual(['offline', seen])
  })

  describe('overview (#887 AC1, AC2, AC5)', () => {
    const repo = 'foomakers/pair'
    const other = 'foomakers/other'
    const path = `/v1/repos/${REPO}/overview`
    const provenance = { protocol: 1, source: 'pair-hub', observedAt: T0.toISOString() }
    const hello = FLEET_EXAMPLES['pair.fleet.v1.runner.hello'].data
    const step = {
      ...FLEET_EXAMPLES['pair.fleet.v1.telemetry.row'].data,
      startedAt: T0.toISOString(),
    }
    const ledger = { schema: 2, workflow: 'implement', durationMs: 100, tokens: step.tokens }
    const seed = async (events: unknown[], credential = 'c1') => {
      expect((await post(events, credential)).status).toBe(200)
    }
    const overview = async (period = 'day', scope = repo) => {
      const res = await get(`/v1/repos/${encodeURIComponent(scope)}/overview?period=${period}`)
      expect(res.status).toBe(200)
      return (await res.json()) as { machines: Doc[]; runs: Doc[]; attention: Doc[]; tokens: Doc[] }
    }

    it('discovers distinct repositories from hello and history, including before any run', async () => {
      expect(await json('/v1/repos')).toMatchObject({ ...provenance, repos: [] })
      await seed([
        ev('runner.hello', 1, 'rnr_example', { data: { ...hello, repos: [repo, other] } }),
        ev('run.snapshot', 2),
        ev('run.ended', 3, 'rnr_example', { pairrepo: 'foomakers/past' }),
      ])
      expect(await json('/v1/repos')).toMatchObject({
        repos: [other, repo, 'foomakers/past'],
      })
    })

    it('returns empty collections when no machines or history match', async () => {
      expect(await overview()).toMatchObject({
        ...provenance,
        repo,
        machines: [],
        runs: [],
        attention: [],
        tokens: [],
      })
    })

    it('lists both online machines, active runs and parked requests oldest first without free text', async () => {
      const older = '2026-12-22T13:00:00.000Z'
      const newer = '2026-12-22T14:00:00.000Z'
      for (const [runner, credential, time] of [
        ['rnr_example', 'c1', newer],
        ['rnr_other', 'c2', older],
      ] as const) {
        await seed(
          [
            ev('runner.hello', 1, runner, { time }),
            ev('run.snapshot', 2, runner, {
              time,
              data: {
                ...FLEET_EXAMPLES['pair.fleet.v1.run.snapshot'].data,
                steps: [{ step: 'review', state: 'running', summary: 'Private prompt' }],
              },
            }),
            ev('run.started', 3, runner, { pairrun: 'waiting', time }),
            ev('step.parked', 4, runner, { pairrun: 'waiting', time }),
            ev('run.ended', 5, runner, { pairrun: 'waiting', time: T0.toISOString() }),
          ],
          credential,
        )
      }
      const view = await overview()
      expect(view.machines).toMatchObject([
        { runnerId: 'rnr_example', state: 'online', protocol: 2, slots: 2 },
        { runnerId: 'rnr_other', state: 'online', protocol: 2, slots: 2 },
      ])
      const active = {
        repo,
        runId: 'implement-878',
        card: '878',
        state: 'running',
        progress: { done: 0, total: 1 },
      }
      expect(view.runs).toMatchObject([
        {
          ...active,
          runnerId: 'rnr_example',
          observedAt: newer,
          source: 'pair-runner/rnr_example',
        },
        { ...active, runnerId: 'rnr_other', observedAt: older, source: 'pair-runner/rnr_other' },
      ])
      const request = {
        repo,
        runId: 'waiting',
        card: '878',
        step: 'review',
        state: 'needs-decision',
      }
      expect(view.attention).toMatchObject([
        { ...request, runnerId: 'rnr_other', observedAt: older },
        { ...request, runnerId: 'rnr_example', observedAt: newer },
      ])
      expect(JSON.stringify(view)).not.toMatch(/One decision is pending|Private prompt/)
    })

    it('keeps queue age across snapshots and resets it on re-parking (F-887-03)', async () => {
      const older = '2026-12-22T12:00:00.000Z'
      const newer = '2026-12-22T13:00:00.000Z'
      const sync = '2026-12-22T14:00:00.000Z'
      const parked = FLEET_EXAMPLES['pair.fleet.v1.step.parked'].data
      await seed([
        ev('runner.hello', 1),
        ev('step.parked', 2, 'rnr_example', { time: older }),
        ev('step.parked', 3, 'rnr_example', { time: newer, pairrun: 'second' }),
      ])
      await seed([
        ev('run.snapshot', 4, 'rnr_example', {
          time: sync,
          data: {
            ...FLEET_EXAMPLES['pair.fleet.v1.run.snapshot'].data,
            state: 'parked',
            steps: [{ step: parked.step, state: parked.state, executions: 2, round: 1 }],
          },
        }),
      ])
      expect((await overview()).attention).toMatchObject([
        { runId: 'implement-878', observedAt: older },
        { runId: 'second', observedAt: newer },
      ])
      await seed([
        ev('step.started', 5, 'rnr_example', { time: sync }),
        ev('step.parked', 6, 'rnr_example', { time: T0.toISOString() }),
      ])
      expect((await overview()).attention).toMatchObject([
        { runId: 'second', observedAt: newer },
        { runId: 'implement-878', observedAt: T0.toISOString() },
      ])
    })

    it('queues only explicit waits through continuation and cold resync (F-887-04)', async () => {
      const root = '/repo'
      const files = new InMemoryFileSystemService(
        { '/repo/.pair/fleet/redaction.json': '{"patterns":[]}' },
        root,
        root,
      )
      const run = { dir: '/repo/.pair/working/runs/quick-887', files }
      await start(
        run,
        {
          file: 'quick.yaml',
          text: `version: 1
name: quick
steps:
  inspect: { kind: generic, skill: inspect, escalate: { needs-decision: continue } }
  publish: { kind: generic, skill: publish }
`,
        },
        { card: '887' },
      )
      const result = { status: 'needs-decision', summary: 'Pending', reason: 'Confirm' }
      await next(run)
      await record(run, 'inspect', result)
      await next(run)
      const identity = { runnerId: 'rnr_example', bootId: 'boot_example' }
      const outbox = openOutbox(files, {
        hub: 'https://fleet.example',
        runnerId: identity.runnerId,
      })
      const stop = watchProjection(files, {
        repos: [{ repo, path: root, telemetry: '/repo/.pair/working/telemetry' }],
        identity,
        outbox: () => outbox,
        after: 1,
        report: async () => {},
      })
      try {
        await stop.snapshot(1)
        const first = outbox.batch(1)
        expect(first.at(-1)?.type).toBe('pair.fleet.v1.run.snapshot')
        await seed([ev('runner.hello', 1), ...first.slice(0, -1)])
        expect
          .soft(await overview())
          .toMatchObject({ runs: [{ runId: 'quick-887' }], attention: [] })
        await seed(first.slice(-1))
        expect.soft((await overview()).attention).toEqual([])

        await record(run, 'publish', result)
        await stop.snapshot(2)
        await seed(outbox.batch(first.at(-1)!.pairseq))
        const waiting = [{ step: 'publish', state: 'needs-decision' }]
        expect.soft((await overview()).attention).toMatchObject(waiting)

        // A fresh projection has no earlier transitions to disambiguate the two outcomes.
        await db.query('DELETE FROM runs')
        const after = outbox.lastPendingSeq
        await stop.snapshot(2)
        await seed(outbox.batch(after))
        expect((await overview()).attention).toMatchObject(waiting)
      } finally {
        await stop()
      }
    })

    it('preserves runner observation, source and hub contact when offline', async () => {
      const observedAt = plus(-2000).toISOString()
      await seed([ev('runner.hello', 1, 'rnr_example', { time: observedAt })])
      expect((await overview()).machines).toMatchObject([{ state: 'online' }])
      clock = plus(181_000)
      expect(await overview()).toMatchObject({
        observedAt: clock.toISOString(),
        machines: [
          {
            state: 'offline',
            lastContact: T0.toISOString(),
            observedAt,
            source: 'pair-runner/rnr_example',
          },
        ],
      })
    })

    it('isolates identical runner, run and card IDs across scopes, including status and tokens', async () => {
      await seed([
        ev('runner.hello', 1, 'rnr_example', { data: { ...hello, repos: [repo, other] } }),
        ev('run.snapshot', 2),
        ev('run.snapshot', 3, 'rnr_example', { pairrepo: other }),
        ev('step.parked', 4, 'rnr_example', { pairrepo: other }),
        ev('run.ended', 5, 'rnr_example', { pairrepo: other }),
        ev('telemetry.row', 6, 'rnr_example', {
          pairrepo: other,
          time: T0.toISOString(),
          data: step,
        }),
      ])
      await seed([ev('runner.hello', 1, 'rnr_other')], 'c2')
      const first = await overview()
      expect(first).toMatchObject({
        machines: [{ runnerId: 'rnr_example' }, { runnerId: 'rnr_other' }],
        runs: [{ repo, state: 'running', card: '878' }],
        attention: [],
        tokens: [],
      })
      expect(JSON.stringify(first)).not.toContain(other)
      expect(await overview('day', other)).toMatchObject({
        machines: [{ runnerId: 'rnr_example' }],
        runs: [],
        attention: [{ repo: other, card: '878' }],
        tokens: [{ measured: 1440, unknown: 1 }],
      })
    })

    it('marks incompatible stored presence and excludes its runs, requests and tokens', async () => {
      await seed([
        ev('runner.hello', 1),
        ev('run.snapshot', 2),
        ev('step.parked', 3, 'rnr_example', { pairrun: 'waiting' }),
        ev('run.ended', 4, 'rnr_example', { pairrun: 'waiting' }),
        ev('telemetry.row', 5, 'rnr_example', { time: T0.toISOString(), data: step }),
      ])
      // Emulate a hub downgrade. Live ingestion rejects unsupported hellos atomically.
      await db.query("UPDATE presence SET doc = jsonb_set(doc, '{protocol}', '[99]')")
      expect(await overview()).toMatchObject({
        machines: [{ runnerId: 'rnr_example', protocol: 'unsupported' }],
        runs: [],
        attention: [],
        tokens: [],
      })
    })

    // #889 F-889-02: incompatible runners stay excluded after changing repositories.
    it('excludes an incompatible runner from history even after its advertised repository changes', async () => {
      await seed([
        ev('runner.hello', 1),
        ev('run.snapshot', 2),
        ev('telemetry.row', 3, 'rnr_example', { time: T0.toISOString(), data: step }),
      ])
      await seed([ev('runner.hello', 1, 'rnr_other'), ev('run.snapshot', 2, 'rnr_other')], 'c2')
      await db.query(
        "UPDATE presence SET doc = jsonb_set(jsonb_set(doc, '{protocol}', '[99]'), '{repos}', '[\"foomakers/other\"]') WHERE runner_id = 'rnr_example'",
      )
      const { runs } = await json(`/v1/repos/${REPO}/runs`)
      expect(runs.map(run => run['runnerId'])).toEqual(['rnr_other'])
    })

    it('counts the latest revision of each attempt and every supervisor row (F-887-01)', async () => {
      const time = plus(-1000).toISOString()
      const row = (seq: number, data: Doc) =>
        ev('telemetry.row', seq, 'rnr_example', { time, data })
      const attempt = { ...step, startedAt: time }
      const provisional = { ...step.tokens, written: { source: 'measured', value: 60 } }
      const supervisor = { ...ledger, type: 'supervisor' }
      await seed([
        ev('runner.hello', 1),
        row(2, { ...attempt, attempt: 1 }),
        row(3, { ...attempt, tokens: provisional }),
        row(4, attempt),
        row(5, supervisor),
        row(6, supervisor),
      ])
      expect((await overview()).tokens).toMatchObject([{ measured: 5760, unknown: 4 }])
    })

    it('groups backfilled steps by execution and supervisors by observation (F-887-02)', async () => {
      const first = '2026-12-16T00:00:00.000Z'
      const today = '2026-12-22T00:00:00.000Z'
      const tokens = { ...step.tokens, written: { source: 'estimated', value: 12 } }
      const supervisor = { ...ledger, type: 'supervisor', tokens }
      const row = (seq: number, time: string, data: Doc) =>
        ev('telemetry.row', seq, 'rnr_example', { time, data })
      await seed([
        ev('runner.hello', 1),
        row(2, T0.toISOString(), { ...step, attempt: 1, startedAt: '2026-12-15T23:59:59.999Z' }),
        row(3, T0.toISOString(), { ...step, startedAt: first }),
        row(4, today, supervisor),
        row(5, T0.toISOString(), { ...step, attempt: 3, startedAt: '2026-12-22T14:59:59.000Z' }),
        row(6, '2026-12-22T14:59:59.500Z', supervisor),
        row(7, T0.toISOString(), { ...ledger, type: 'run', status: 'done', steps: 1 }),
      ])
      expect((await overview()).tokens).toEqual([
        { start: today, measured: 1200, estimated: 12, unknown: 1 },
        { start: '2026-12-22T14:00:00.000Z', measured: 2640, estimated: 12, unknown: 2 },
      ])
      expect((await overview('week')).tokens).toEqual([
        { start: first, measured: 1440, estimated: 0, unknown: 1 },
        { start: today, measured: 3840, estimated: 24, unknown: 3 },
      ])
    })

    it.each([`${path}?period=month`, '/v1/repos/*/overview?period=day'])(
      'rejects an invalid period or wildcard scope on %s',
      async url => {
        expect((await get(url)).status).toBe(400)
      },
    )
  })

  describe('runs', () => {
    const order = [
      { step: 'verify', state: 'ok' },
      { step: 'implement', state: 'running' },
      { step: 'review', state: 'pending' },
    ]
    beforeEach(async () => {
      await post([snapshot(4, 'rnr_example', order)], 'c1')
    })

    it('lists runs and reads one with steps in snapshot order, progress, observedAt and source', async () => {
      const run = {
        runKey: 'rnr_example:implement-878',
        runnerId: 'rnr_example',
        repo: 'foomakers/pair',
        runId: 'implement-878',
        instanceId: 'inst_example',
        state: 'running',
        progress: { done: 1, total: 3 },
        observedAt: '2026-12-22T15:04:05.120Z',
        source: 'pair-runner/rnr_example',
      }
      const list = await json(`/v1/repos/${REPO}/runs`)
      expect(list.runs).toHaveLength(1)
      expect(list.runs[0]).toMatchObject(run)
      const one = await json(`/v1/repos/${REPO}/runs/${encodeURIComponent(run.runKey)}`)
      expect(one.run).toMatchObject(run)
      expect(one.run.steps.map((s: Doc) => [s['step'], s['state']])).toEqual(
        order.map(s => [s['step'], s['state']]),
      )
      expect(one.run.steps[0]).toMatchObject({
        observedAt: run.observedAt,
        source: run.source,
      })
    })

    // #889 AC1. Run summaries repeat usage, and revisions replace earlier step values.
    it('lists only current instance step and supervisor tokens for each run', async () => {
      const step = FLEET_EXAMPLES['pair.fleet.v1.telemetry.row'].data
      const tokens = { ...step.tokens, written: { source: 'estimated', value: 12 } }
      const ledger = { schema: 2, workflow: 'implement', durationMs: 100, tokens }
      const restart = { pairinstance: 'inst_restart' }
      const row = (seq: number, data: Doc) =>
        ev('telemetry.row', seq, 'rnr_example', { ...restart, data })
      const events = [
        ev('telemetry.row', 5),
        ev('run.started', 6, 'rnr_example', restart),
        row(7, { ...step, tokens }),
        row(8, step),
        row(9, { ...ledger, type: 'supervisor' }),
        row(10, { ...ledger, type: 'run', status: 'done', steps: 1 }),
      ]
      expect((await post(events, 'c1')).status).toBe(200)
      const list = await json(`/v1/repos/${REPO}/runs`)
      expect(list.runs).toMatchObject([
        { instanceId: 'inst_restart', tokens: { measured: 2640, estimated: 12, unknown: 2 } },
      ])
    })

    // #888 AC1, AC6. A runner boot is independent of the workflow instance.
    it('#888 keeps resumed rounds together and opens a restart as a separate history', async () => {
      const url = `/v1/repos/${REPO}/runs/rnr_example%3Aimplement-878`
      const row = FLEET_EXAMPLES['pair.fleet.v1.telemetry.row'].data
      const progress = { done: 3, total: 7, loops: [{ step: 'review', round: 2, max: 3 }] }
      const findings = { open: 2, resolved: 1, new: 1 }
      expect(
        (
          await post(
            [
              ev('step.ended', 5),
              ev('telemetry.row', 6, 'rnr_example', { data: { ...row, findingCounts: findings } }),
              ev('run.started', 7, 'rnr_example', { pairboot: 'boot_new' }),
              ev('telemetry.row', 8, 'rnr_example', {
                data: { ...row, round: 2, attempt: 3, status: 'ok' },
              }),
              ev('run.snapshot', 9, 'rnr_example', {
                type: 'pair.fleet.v2.run.progress',
                data: progress,
              }),
            ],
            'c1',
          )
        ).status,
      ).toBe(200)
      const resumed = {
        instanceId: 'inst_example',
        workflowProgress: progress,
        steps: expect.arrayContaining([
          expect.objectContaining({
            step: 'review',
            attempts: [
              expect.objectContaining({
                round: 1,
                state: 'needs-decision',
                summary: 'Review complete.',
                findingCounts: findings,
              }),
              expect.objectContaining({ round: 2, state: 'ok' }),
            ],
          }),
        ]),
      }
      expect((await json(url)).run).toMatchObject(resumed)
      expect(
        (await post([ev('run.started', 10, 'rnr_example', { pairinstance: 'inst_restart' })], 'c1'))
          .status,
      ).toBe(200)
      expect((await json(url)).run).toMatchObject({
        instanceId: 'inst_restart',
        instances: expect.arrayContaining(['inst_example', 'inst_restart']),
        steps: [],
      })
      expect((await json(url + '?instance=inst_example')).run).toMatchObject(resumed)
      expect((await get(url + '?instance=missing')).status).toBe(404)
    })

    it('#888 links a fan-out parent only when visible in this repo, including another runner', async () => {
      const url = `/v1/repos/${REPO}/runs/rnr_example%3Aimplement-878`
      expect(
        (
          await post(
            [
              ev('run.started', 5, 'rnr_example', {
                type: 'pair.fleet.v2.run.parent',
                data: { parentRun: 'delivery' },
              }),
            ],
            'c1',
          )
        ).status,
      ).toBe(200)
      await post(
        [ev('run.started', 1, 'rnr_other', { pairrun: 'delivery', pairrepo: 'other/pair' })],
        'c2',
      )
      expect((await json(url)).run).toMatchObject({ parentRun: 'delivery', parentKey: null })
      await post([ev('run.started', 2, 'rnr_other', { pairrun: 'delivery' })], 'c2')
      expect((await json(url)).run).toMatchObject({ parentKey: 'rnr_other:delivery' })
    })

    it('an unknown run → 404', async () => {
      const res = await get(`/v1/repos/${REPO}/runs/rnr_example%3Anope`)
      expect(res.status).toBe(404)
    })

    it('malformed percent-encoding → 400', async () => {
      const res = await get(`/v1/repos/${REPO}/runs/%E0%A4%A`)
      expect(res.status).toBe(400)
    })

    it('two runners with the same runId stay separate', async () => {
      await post([snapshot(4, 'rnr_other', [{ step: 'only', state: 'ok' }])], 'c2')
      const { runs } = await json(`/v1/repos/${REPO}/runs`)
      expect(runs.map((r: Doc) => r['runKey']).sort()).toEqual([
        'rnr_example:implement-878',
        'rnr_other:implement-878',
      ])
      const other = await json(`/v1/repos/${REPO}/runs/rnr_other%3Aimplement-878`)
      expect(other.run.steps.map((s: Doc) => s['step'])).toEqual(['only'])
    })
  })

  describe('loopback only', () => {
    it.each([
      ['X-Forwarded-For', { 'x-forwarded-for': '203.0.113.9' }],
      ['Forwarded', { forwarded: 'for=203.0.113.9' }],
    ])('%s → 403', async (_n, headers) => {
      expect((await get('/v1/runners', headers)).status).toBe(403)
    })

    describe.each(['/', '/v1/runners'])('Host allow-list on %s (#887 AC4)', path => {
      it.each([
        ['127.0.0.1:8080', 200],
        ['localhost', 200],
        ['[::1]:8080', 200],
        ['hub.example.com', 403],
        ['127.0.0.2:8080', 403],
      ] as const)('Host %s → %i', async (host, expected) => {
        const status = await new Promise<number>((resolve, reject) => {
          request(`${base}${path}`, { headers: { host } }, res => {
            res.resume()
            resolve(res.statusCode ?? 0)
          })
            .on('error', reject)
            .end()
        })
        expect(status).toBe(expected)
      })
    })

    it.skipIf(!LAN)('a non-loopback peer → 403', async () => {
      const open = createFleetServer({ db, now: () => clock })
      const port = await listen(open, '0.0.0.0')
      try {
        const res = await fetch(`http://${LAN}:${port}/v1/runners`, {
          headers: { host: 'localhost' },
        })
        expect(res.status).toBe(403)
      } finally {
        await new Promise(r => open.close(r))
      }
    })
  })
  describe('step logs (#886 AC1, AC3–5)', () => {
    const path = '/v1/runs/rnr_example%3Aimplement-878/steps/implement/log'
    const claim = (credential: string, wait = 0) =>
      get(`/v1/requests?wait=${wait}`, { authorization: `Bearer ${credential}` })
    const readLog = async () => (await get(path)).json()
    const deliver = (seq: number, id: string, extra: Record<string, unknown> = {}) =>
      post(
        [
          ev('log.chunk', seq, 'rnr_example', {
            data: {
              step: 'implement',
              attempt: 1,
              requestId: id,
              captureId: id,
              offset: 0,
              final: true,
              text: 'redacted\n',
              ...extra,
            },
          }),
        ],
        'c1',
      )

    beforeEach(async () => {
      await post(
        [
          ev('runner.hello', 1),
          ev('run.snapshot', 2, 'rnr_example', {
            data: {
              ...FLEET_EXAMPLES['pair.fleet.v1.run.snapshot'].data,
              steps: [{ step: 'implement', state: 'ok', executions: 1 }],
            },
          }),
        ],
        'c1',
      )
    })

    it('requests one capture from its runner and retains it with offline provenance', async () => {
      const first = readLog()
      const found = await claim('c1', 2)
      expect(found.status).toBe(200)
      const { request: log } = (await found.json()) as { request: FleetLogRequest }
      expect(log).toMatchObject({
        type: 'log.request',
        repo: 'foomakers/pair',
        step: 'implement',
        attempt: 1,
      })
      expect((await claim('c2')).status).toBe(204)
      expect((await deliver(3, log.id)).status).toBe(200)
      const cached = {
        status: 'available',
        runnerId: 'rnr_example',
        acquiredAt: T0.toISOString(),
        text: 'redacted\n',
      }
      expect(await first).toEqual(cached)
      expect(await readLog()).toEqual(cached)
      expect((await claim('c1')).status).toBe(204)
      clock = plus(181_000)
      expect(await readLog()).toEqual(cached)
      await purgeEvents(db, 30, plus(31 * 86_400_000))
      expect(await readLog()).toEqual({ status: 'unavailable', reason: 'offline' })
    })

    // #888 AC2, AC6. A newer execution's transcript cannot stand in for an earlier one.
    it('#888 serves a cached step log only for the requested instance, attempt and round', async () => {
      const execution = { step: 'implement', attempt: 3, round: 2 }
      const response = await post(
        [
          ev('step.ended', 3, 'rnr_example', {
            data: { ...execution, kind: 'review', state: 'ok' },
          }),
          ev('log.chunk', 4, 'rnr_example', {
            data: {
              ...execution,
              captureId: '00000000-0000-4000-8000-000000000004',
              offset: 0,
              final: true,
              text: 'Latest review',
            },
          }),
        ],
        'c1',
      )
      expect(response.status).toBe(200)
      const scoped = async (query: string) => (await get(`${path}?repo=${REPO}&${query}`)).json()
      const current = 'instance=inst_example&attempt=3&round=2'
      expect(await scoped(current)).toMatchObject({ status: 'available', text: 'Latest review' })
      for (const query of [
        'instance=inst_first&attempt=3&round=2',
        'instance=inst_example&attempt=2&round=2',
        'instance=inst_example&attempt=3&round=1',
        'instance=inst_example&attempt=3',
      ]) {
        expect
          .soft(await scoped(query), query)
          .toMatchObject({ status: 'unavailable', reason: 'no-transcript' })
      }
      expect((await claim('c1')).status).toBe(204)
    })

    it('returns 404 for unknown coordinates and rejects untrusted callers', async () => {
      expect((await get(path.replace('implement/log', 'unknown/log'))).status).toBe(404)
      expect((await get(path, { 'x-forwarded-for': '127.0.0.1' })).status).toBe(403)
      expect((await claim('incorrect')).status).toBe(401)
    })

    it.each(['no-transcript', 'engine-unsupported'])(
      'returns the runner outcome %s',
      async reason => {
        const first = readLog()
        const { request: log } = (await (await claim('c1', 2)).json()) as {
          request: FleetLogRequest
        }
        expect((await deliver(3, log.id, { text: '', unavailable: reason })).status).toBe(200)
        expect(await first).toEqual({ status: 'unavailable', reason })
      },
    )

    it('keeps a partial copy offline and replaces it on the next online acquisition', async () => {
      const first = readLog()
      const { request: log } = (await (await claim('c1', 2)).json()) as { request: FleetLogRequest }
      expect((await deliver(3, log.id, { final: false, text: 'partial' })).status).toBe(200)
      clock = plus(181_000)
      expect(await first).toMatchObject({ status: 'partial', text: 'partial' })
      expect(await readLog()).toMatchObject({ status: 'partial', text: 'partial' })
      await post([ev('runner.heartbeat', 4)], 'c1')
      const retry = readLog()
      const { request: next } = (await (await claim('c1', 2)).json()) as {
        request: FleetLogRequest
      }
      expect((await deliver(5, next.id)).status).toBe(200)
      expect(await retry).toMatchObject({ status: 'available', text: 'redacted\n' })
    })
  })
})
