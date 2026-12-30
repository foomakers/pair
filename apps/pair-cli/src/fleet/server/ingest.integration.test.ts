import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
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
type V1Name<Type> = Type extends `pair.fleet.v1.${infer Name}` ? Name : never
type ExampleName = V1Name<keyof typeof FLEET_EXAMPLES>

const RUNNER = 'rnr_example'
const CRED = 'cred-example'
const T0 = new Date('2026-12-22T15:00:00.000Z')

/** Example event with its own sequence and id; `over` replaces any field. */
const ev = (name: ExampleName, seq: number, over: Doc = {}): Doc => ({
  ...FLEET_EXAMPLES[`pair.fleet.v1.${name}`],
  id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
  pairseq: seq,
  ...over,
})
const hello = (seq: number, boot: string, time = T0.toISOString(), protocol = [1]): Doc =>
  ev('runner.hello', seq, {
    pairboot: boot,
    time,
    data: { ...FLEET_EXAMPLES['pair.fleet.v1.runner.hello'].data, protocol },
  })
const unknown = (seq: number): Doc =>
  ev('runner.heartbeat', seq, { type: 'pair.fleet.v1.future.thing', data: {} })

// #882 T-3: authenticated ingest, dedupe, ack (AC2, AC4; ADR-046)
describe.skipIf(!FLEET_TEST_DB)('POST /v1/events', () => {
  let drop: () => Promise<void>
  let db: Pool
  let server: Server
  let base: string
  let clock = T0

  const post = (batch: unknown, auth: string | null = `Bearer ${CRED}`, url = base) =>
    fetch(`${url}/v1/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: typeof batch === 'string' ? batch : JSON.stringify(batch),
    })
  const count = async (table: string) =>
    Number((await db.query(`SELECT count(*) FROM ${table}`)).rows[0].count)
  const acked = async () =>
    Number(
      (await db.query(`SELECT acked_seq FROM runners WHERE runner_id = $1`, [RUNNER])).rows[0]
        .acked_seq,
    )
  const nothingSaved = async () => {
    expect([await count('events'), await count('rejected_types'), await acked()]).toEqual([0, 0, 0])
  }

  beforeAll(async () => {
    const created = await createTestDatabase()
    drop = created.drop
    db = openDatabase(created.url)
    await migrate(db, fileSystemService)
    server = createFleetServer({ db, now: () => clock })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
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
      `INSERT INTO runners (runner_id, credential_hash) VALUES ($1, $2), ('rnr_other', $3)`,
      [RUNNER, hashCredential(CRED), hashCredential('cred-other')],
    )
  })

  it.each([
    ['missing', null],
    ['wrong', 'Bearer nope'],
    ['revoked', `Bearer ${CRED}`],
  ])('%s credential → 401, nothing saved', async (kind, auth) => {
    if (kind === 'revoked')
      await db.query(`UPDATE runners SET revoked_at = now() WHERE runner_id = $1`, [RUNNER])
    const res = await post([hello(1, 'boot_a')], auth)
    expect(res.status).toBe(401)
    await nothingSaved()
  })

  it('a batch of another runner → 403, nothing saved', async () => {
    const res = await post([hello(1, 'boot_a')], 'Bearer cred-other')
    expect(res.status).toBe(403)
    await nothingSaved()
  })

  it('new batch → 200 with ackedSeq; the same batch again stores events once', async () => {
    const batch = [ev('runner.heartbeat', 1), ev('runner.heartbeat', 2)]
    const first = await post(batch)
    const second = await post(batch)
    expect([first.status, await first.json()]).toEqual([200, { ackedSeq: 2 }])
    expect([second.status, await second.json()]).toEqual([200, { ackedSeq: 2 }])
    expect(await count('events')).toBe(2)
  })

  it('a gap holds ackedSeq at the last contiguous sequence; resending the missing events moves it past stored ones', async () => {
    const heartbeat = (seq: number) => ev('runner.heartbeat', seq)
    expect(await (await post([heartbeat(1), heartbeat(2)])).json()).toEqual({ ackedSeq: 2 })
    expect(await (await post([heartbeat(4), heartbeat(5)])).json()).toEqual({ ackedSeq: 2 })
    expect(await (await post([heartbeat(3)])).json()).toEqual({ ackedSeq: 5 })
    expect(await count('events')).toBe(5)
  })

  it('a later run.snapshot closes a gap', async () => {
    await post([ev('runner.heartbeat', 1)])
    const res = await post([ev('run.snapshot', 5)])
    expect(await res.json()).toEqual({ ackedSeq: 5 })
  })

  it('an unknown type is recorded once even when resent, and its sequence counts', async () => {
    const batch = [ev('runner.heartbeat', 1), unknown(2), ev('runner.heartbeat', 3)]
    await post(batch)
    const res = await post(batch)
    expect(await res.json()).toEqual({ ackedSeq: 3 })
    const { rows } = await db.query(`SELECT runner_id, seq, type FROM rejected_types`)
    expect(rows).toEqual([{ runner_id: RUNNER, seq: '2', type: 'pair.fleet.v1.future.thing' }])
    expect(await count('events')).toBe(2)
  })

  it('one invalid event among good ones → 400, nothing saved', async () => {
    const bad = ev('runner.heartbeat', 2, { data: { activeRuns: 'many' } })
    const res = await post([ev('runner.heartbeat', 1), bad, ev('runner.heartbeat', 3)])
    expect(res.status).toBe(400)
    await nothingSaved()
  })

  it('a body over 1,000,000 bytes → 400', async () => {
    const res = await post(`[${' '.repeat(1_000_000)}]`)
    expect(res.status).toBe(400)
    await nothingSaved()
  })

  it('NUL and a lone surrogate in log.chunk are stored as U+FFFD', async () => {
    const data = { ...FLEET_EXAMPLES['pair.fleet.v1.log.chunk'].data, text: 'a\u0000b\ud800c' }
    const res = await post([ev('log.chunk', 1, { data })])
    expect(res.status).toBe(200)
    const { rows } = await db.query(`SELECT doc->'data'->>'text' AS text FROM events`)
    expect(rows).toEqual([{ text: 'a\ufffdb\ufffdc' }])
  })

  it('a v1-only runner.hello → 200 with protocol 1', async () => {
    const res = await post([hello(1, 'boot_a')])
    expect([res.status, await res.json()]).toEqual([200, { ackedSeq: 1, protocol: 1 }])
  })

  // #885 T-4 AC1: negotiate v2 for snapshots with exact workflow progress.
  it('negotiates the highest mutual snapshot protocol for a hello offering [1, 2]', async () => {
    const res = await post([hello(1, 'boot_a', T0.toISOString(), [1, 2])])
    expect([res.status, await res.json()]).toEqual([200, { ackedSeq: 1, protocol: 2 }])
  })

  it('a hello offering only [3] → 400 unsupported-protocol, nothing saved', async () => {
    const res = await post([hello(1, 'boot_a', T0.toISOString(), [3])])
    expect([res.status, await res.json()]).toEqual([
      400,
      { error: 'unsupported-protocol', supported: [1, 2] },
    ])
    await nothingSaved()
  })

  describe('a second pairboot', () => {
    beforeEach(async () => {
      await post([hello(1, 'boot_a')])
      clock = new Date(T0.getTime() + 60_000)
    })

    it('hello while the first boot is active → 409 boot-active, nothing saved', async () => {
      const res = await post([hello(2, 'boot_b', clock.toISOString())])
      expect([res.status, await res.json()]).toEqual([409, { error: 'boot-active' }])
      expect(await count('events')).toBe(1)
      expect(await acked()).toBe(1)
    })

    it('is allowed once the first boot said bye', async () => {
      await post([ev('runner.bye', 2, { time: clock.toISOString(), pairboot: 'boot_a' })])
      const res = await post([hello(3, 'boot_b', clock.toISOString())])
      expect(res.status).toBe(200)
    })

    // PR #911 R1-02: the resent batch never changes, only the hub clock does
    const at = (s: number) => new Date(T0.getTime() + s * 1000).toISOString()
    it.each([
      ['the hello alone', [hello(2, 'boot_b', at(60))]],
      [
        'an undelivered heartbeat of the first boot, then the hello',
        [
          ev('runner.heartbeat', 2, { time: at(30), pairboot: 'boot_a' }),
          hello(3, 'boot_b', at(60)),
        ],
      ],
      ['the hellos of two restarts', [hello(2, 'boot_x', at(50)), hello(3, 'boot_b', at(60))]],
    ])('%s: 409 until the first boot is offline, then 200', async (_n, batch) => {
      expect((await post(batch)).status).toBe(409)
      clock = new Date(T0.getTime() + 180_000)
      expect((await post(batch)).status).toBe(409)
      clock = new Date(T0.getTime() + 180_001)
      expect((await post(batch)).status).toBe(200)
      const { rows } = await db.query(`SELECT doc->>'bootId' AS boot FROM presence`)
      expect(rows).toEqual([{ boot: 'boot_b' }])
    })
  })

  it('a replayed outbox [old hello, new boot hello 181 s later by event time] is accepted', async () => {
    const later = new Date(T0.getTime() + 181_000).toISOString()
    const res = await post([hello(1, 'boot_a'), hello(2, 'boot_b', later)])
    expect([res.status, await res.json()]).toEqual([200, { ackedSeq: 2, protocol: 1 }])
  })

  it('an event id too long to index → 400, nothing saved', async () => {
    const id = randomBytes(3000).toString('hex')
    const res = await post([ev('runner.heartbeat', 1, { id })])
    expect(res.status).toBe(400)
    await nothingSaved()
  })

  it('a replay after a refused hello still sees the first boot as active → 409', async () => {
    const at = (s: number) => new Date(T0.getTime() + s * 1000)
    await post([hello(1, 'boot_a')])
    clock = at(190)
    await post([ev('runner.heartbeat', 2, { time: at(190).toISOString(), pairboot: 'boot_a' })])
    clock = at(300)
    const res = await post([
      hello(3, 'boot_x', at(100).toISOString()),
      hello(4, 'boot_c', at(300).toISOString()),
    ])
    expect([res.status, await res.json()]).toEqual([409, { error: 'boot-active' }])
  })

  // AC3 through ingest
  it('run and step events are projected; an older unseen event changes nothing', async () => {
    await post([ev('run.started', 1), ev('step.started', 4), ev('step.ended', 5)])
    const snapshot = async () => ({
      runs: (await db.query('SELECT doc FROM runs')).rows,
      steps: (await db.query('SELECT doc FROM steps')).rows,
    })
    const before = await snapshot()
    expect(before.runs).toHaveLength(1)
    expect(before.steps).toHaveLength(1)
    await post([ev('step.started', 3)])
    expect(await snapshot()).toEqual(before)
  })

  it('database down → 503', async () => {
    const dead = openDatabase('postgres://fleet:x@127.0.0.1:1/fleet')
    const down = createFleetServer({ db: dead, now: () => clock })
    await new Promise<void>(r => down.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${(down.address() as AddressInfo).port}`
    const res = await post([ev('runner.heartbeat', 1)], `Bearer ${CRED}`, url)
    await new Promise(r => down.close(r))
    await dead.end()
    expect(res.status).toBe(503)
  })
})
