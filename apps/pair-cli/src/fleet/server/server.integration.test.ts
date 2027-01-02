import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { IncomingMessage, Server } from 'node:http'
import { get } from 'node:http'
import type { Pool } from 'pg'
import { fileSystemService } from '@pair/content-ops'
import { migrate, openDatabase } from './db'
import { createFleetServer } from './server'
import { createTestDatabase, FLEET_TEST_DB } from '../../test-utils/fleet-db'

const listen = (s: Server) =>
  new Promise<string>(r =>
    s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)),
  )
const close = (s: Server) => new Promise(r => s.close(r))

// #887 T-1: exercise the installed layout, including the exported Next chunks.
it('serves the Fleet export and confines requests to its public assets', async () => {
  const db = openDatabase('postgres://127.0.0.1:1/fleet')
  const server = createFleetServer({ db })
  const base = await listen(server)
  try {
    const page = await fetch(base)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toContain('text/html')
    const html = await page.text()
    expect(html).toContain('Fleet')
    const chunk = html.match(/src="(\/_next\/static\/[^"]+\.js)"/)?.[1]
    expect(chunk).toBeDefined()
    const asset = await fetch(base + chunk)
    expect(asset.status).toBe(200)
    expect(asset.headers.get('content-type')).toContain('javascript')
    const status = await new Promise(resolve => {
      get(base, { path: '/_next/static/../../../package.json' }, response => {
        response.resume()
        resolve(response.statusCode)
      })
    })
    expect(status).toBe(404)
  } finally {
    await close(server)
    await db.end()
  }
})

// #887 AC4, AC6 and #888 T-2: shell worker and direct run reloads are loopback-only.
it.each([
  ['/fleet-sw.js', 'localhost', 200, 'javascript'],
  ['/fleet-sw.js', 'hub.example.com', 403, ''],
  ['/run?key=rnr_laptop%3Aimplement-888&repo=foomakers%2Fpair', 'localhost', 200, 'text/html'],
  ['/run?key=rnr_laptop%3Aimplement-888&repo=foomakers%2Fpair', 'hub.example.com', 403, ''],
] as const)('GET %s with Host %s → %i', async (path, host, expected, type) => {
  const db = openDatabase('postgres://127.0.0.1:1/fleet')
  const server = createFleetServer({ db })
  const base = await listen(server)
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(base + path, { headers: { host } }, resolve).on('error', reject)
    })
    response.resume()
    expect(response.statusCode).toBe(expected)
    if (expected === 200) expect(response.headers['content-type']).toContain(type)
  } finally {
    await close(server)
    await db.end()
  }
})

// #882 T-2: schema migrations (ADR-046 Storage) and GET /health
describe.skipIf(!FLEET_TEST_DB)('fleet hub schema and /health', () => {
  let drop: () => Promise<void>
  let url: string
  let db: Pool

  beforeAll(async () => {
    ;({ url, drop } = await createTestDatabase())
    db = openDatabase(url)
  })
  afterAll(async () => {
    await db.end()
    await drop()
  })

  it('first start migrates; /health answers 200', async () => {
    await migrate(db, fileSystemService)
    const server = createFleetServer({ db })
    const base = await listen(server)
    const res = await fetch(`${base}/health`)
    await close(server)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok', db: 'ok' })
  })

  it('migrating again keeps existing rows', async () => {
    await db.query(`INSERT INTO runners (runner_id, credential_hash) VALUES ('r1', 'h1')`)
    await migrate(db, fileSystemService)
    const { rows } = await db.query(`SELECT runner_id FROM runners`)
    expect(rows).toEqual([{ runner_id: 'r1' }])
  })

  it('two concurrent migrations both succeed', async () => {
    const fresh = await createTestDatabase()
    const a = openDatabase(fresh.url)
    const b = openDatabase(fresh.url)
    try {
      await expect(
        Promise.all([migrate(a, fileSystemService), migrate(b, fileSystemService)]),
      ).resolves.toBeDefined()
      const { rows } = await a.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
      )
      expect(rows.map(r => r.table_name)).toEqual(
        expect.arrayContaining([
          'runners',
          'events',
          'runs',
          'steps',
          'presence',
          'rejected_types',
        ]),
      )
    } finally {
      await a.end()
      await b.end()
      await fresh.drop()
    }
  })

  it('/health is 503 when the database is unreachable', async () => {
    const dead = openDatabase('postgres://fleet:x@127.0.0.1:1/fleet') // closed local port
    const server = createFleetServer({ db: dead })
    const base = await listen(server)
    const res = await fetch(`${base}/health`)
    await close(server)
    await dead.end()
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ status: 'error', db: 'unreachable' })
  })
})
