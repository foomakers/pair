import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import type { Pool } from 'pg'
import { fileSystemService } from '@pair/content-ops'
import { FLEET_EXAMPLES } from '../protocol'
import { hashCredential } from './auth'
import { migrate, openDatabase } from './db'
import { createFleetServer } from './server'
import { createTestDatabase, FLEET_TEST_DB } from '../../test-utils/fleet-db'

const T0 = new Date('2026-12-24T10:00:00.000Z')
const after = (minutes: number, seconds: number) =>
  new Date(T0.getTime() + (minutes * 60 + seconds) * 1000)

// #883 T-1: one-time codes, enrollment and revocation (AC1-AC4)
describe.skipIf(!FLEET_TEST_DB)('fleet enrollment', () => {
  let drop: () => Promise<void>
  let db: Pool
  let server: Server
  let base: string
  let clock = T0

  const call = (method: string, path: string, bearer?: string, headers = {}) =>
    fetch(`${base}${path}`, {
      method,
      headers: { ...headers, ...(bearer && { authorization: `Bearer ${bearer}` }) },
    })
  const newCode = async () =>
    ((await (await call('POST', '/v1/enroll-codes')).json()) as { code: string }).code
  const enroll = (code?: string) => call('POST', '/v1/enroll', code)
  const newRunner = async () =>
    (await (await enroll(await newCode())).json()) as { runnerId: string; credential: string }
  const ingest = (runnerId: string, credential: string) =>
    fetch(`${base}/v1/events`, {
      method: 'POST',
      headers: { authorization: `Bearer ${credential}` },
      body: JSON.stringify([
        {
          ...FLEET_EXAMPLES['pair.fleet.v1.runner.heartbeat'],
          source: `pair-runner/${runnerId}`,
          pairrunner: runnerId,
          pairseq: 1,
        },
      ]),
    })
  const dump = async (table: string) => JSON.stringify((await db.query(`TABLE ${table}`)).rows)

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
    await db.query('TRUNCATE enroll_codes, runners CASCADE')
  })

  it('gives a loopback client a readable 8-character code for 10 minutes, stored as a hash', async () => {
    const res = await call('POST', '/v1/enroll-codes')
    const body = (await res.json()) as { code: string }
    expect(res.status).toBe(200)
    expect(body).toEqual({
      // Readable: no 0/O or 1/I
      code: expect.stringMatching(/^[2-9A-HJ-NP-Z]{8}$/),
      expiresAt: '2026-12-24T10:10:00.000Z',
    })
    const stored = await dump('enroll_codes')
    expect(stored).toContain(hashCredential(body.code))
    expect(stored).not.toContain(body.code)
  })

  it('refuses a code to a client behind a proxy', async () => {
    const res = await call('POST', '/v1/enroll-codes', undefined, {
      'x-forwarded-for': '203.0.113.7',
    })
    expect([res.status, await res.json()]).toEqual([403, { error: 'loopback-only' }])
    expect(await dump('enroll_codes')).toBe('[]')
  })

  it('exchanges a code at 9:59 for a 32-byte credential that can ingest, stored as a hash', async () => {
    const code = await newCode()
    clock = after(9, 59)
    const res = await enroll(code)
    const { runnerId, credential } = (await res.json()) as Record<string, string>
    expect(res.status).toBe(200)
    expect(Buffer.from(credential!, 'base64url')).toHaveLength(32)
    const stored = await dump('runners')
    expect(stored).toContain(hashCredential(credential!))
    expect(stored).not.toContain(credential)
    expect((await ingest(runnerId!, credential!)).status).toBe(200)
  })

  it.each([
    ['expired', 'code-expired'],
    ['used', 'code-used'],
    ['wrong', 'code-unknown'],
    ['missing', 'unauthorized'],
  ])('refuses a code that is %s and creates no runner', async (kind, error) => {
    const code = await newCode()
    if (kind === 'expired') clock = after(10, 1)
    if (kind === 'used') await enroll(code)
    const before = await dump('runners')
    const sent = { wrong: 'WRNGWRNG', missing: undefined }
    const res = await enroll(kind in sent ? sent[kind as keyof typeof sent] : code)
    expect([res.status, await res.json()]).toEqual([401, { error }])
    expect(await dump('runners')).toBe(before)
  })

  it('accepts a code once when two machines send it together', async () => {
    const code = await newCode()
    const statuses = (await Promise.all([enroll(code), enroll(code)])).map(res => res.status)
    expect(statuses.sort()).toEqual([200, 401])
  })

  it('revokes only the calling runner: its next ingest gets 401', async () => {
    const [left, stays] = [await newRunner(), await newRunner()]
    const res = await call('DELETE', '/v1/runners/self', left.credential)
    expect(res.status).toBe(200)
    expect((await ingest(left.runnerId, left.credential)).status).toBe(401)
    expect((await ingest(stays.runnerId, stays.credential)).status).toBe(200)
  })

  it('refuses a revocation without a valid credential', async () => {
    const res = await call('DELETE', '/v1/runners/self', 'nope')
    expect([res.status, await res.json()]).toEqual([401, { error: 'unauthorized' }])
  })
})
