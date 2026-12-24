import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { request } from 'node:http'
import { networkInterfaces } from 'node:os'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import type { Pool } from 'pg'
import { fileSystemService } from '@pair/content-ops'
import { FLEET_EXAMPLES } from '../protocol'
import { hashCredential } from './auth'
import { migrate, openDatabase } from './db'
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

    it('a non-loopback Host → 403', async () => {
      const status = await new Promise<number>((resolve, reject) => {
        const url = new URL(base)
        request(
          {
            host: url.hostname,
            port: url.port,
            path: '/v1/runners',
            headers: { host: 'hub.example.com' },
          },
          res => {
            res.resume()
            resolve(res.statusCode ?? 0)
          },
        )
          .on('error', reject)
          .end()
      })
      expect(status).toBe(403)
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
})
