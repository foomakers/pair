import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from 'pg'
import { fileSystemService } from '@pair/content-ops'
import { migrate, openDatabase } from './db'
import { purgeEvents } from './retention'
import { createTestDatabase, FLEET_TEST_DB } from '../../test-utils/fleet-db'

const NOW = new Date('2026-12-22T12:00:00.000Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000)

// #882 AC7: retention deletes by receipt time, keeps projections
describe.skipIf(!FLEET_TEST_DB)('purgeEvents', () => {
  let drop: () => Promise<void>
  let db: Pool

  beforeAll(async () => {
    const created = await createTestDatabase()
    drop = created.drop
    db = openDatabase(created.url)
    await migrate(db, fileSystemService)
    await db.query(
      `INSERT INTO runners (runner_id, credential_hash, acked_seq) VALUES ('r1', 'h', 5)`,
    )
    for (const [id, age] of [
      ['old', 31],
      ['new', 29],
    ] as const) {
      await db.query(
        `INSERT INTO events (source, id, runner_id, seq, repo, run_id, instance_id, received_at, doc)
         VALUES ('s', $1, 'r1', $2, 'o/n', 'run', 'i', $3, '{}')`,
        [id, age, daysAgo(age)],
      )
      await db.query(
        `INSERT INTO rejected_types (runner_id, seq, type, received_at) VALUES ('r1', $1, 't', $2)`,
        [age, daysAgo(age)],
      )
    }
    await db.query(
      `INSERT INTO runs (runner_id, repo, run_id, instance_id, seq, doc) VALUES ('r1', 'o/n', 'run', 'i', 1, '{}')`,
    )
    await db.query(
      `INSERT INTO steps (runner_id, repo, run_id, step, instance_id, seq, position, doc) VALUES ('r1', 'o/n', 'run', 's', 'i', 1, 0, '{}')`,
    )
  })
  afterAll(async () => {
    await db.end()
    await drop()
  })

  it('deletes events and rejected types older than the retention, keeps newer ones and projections', async () => {
    const deleted = await purgeEvents(db, 30, NOW)
    expect(deleted).toBe(1)
    expect((await db.query('SELECT id FROM events')).rows).toEqual([{ id: 'new' }])
    expect((await db.query('SELECT seq FROM rejected_types')).rows).toEqual([{ seq: '29' }])
    const kept = await Promise.all(
      ['runs', 'steps'].map(async t =>
        Number((await db.query(`SELECT count(*) FROM ${t}`)).rows[0].count),
      ),
    )
    expect(kept).toEqual([1, 1])
    expect((await db.query('SELECT acked_seq FROM runners')).rows).toEqual([{ acked_seq: '5' }])
  })
})
