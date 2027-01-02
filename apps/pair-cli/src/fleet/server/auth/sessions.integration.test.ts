import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from 'pg'
import { fileSystemService } from '@pair/content-ops'
import { createTestDatabase, FLEET_TEST_DB } from '../../../test-utils/fleet-db'
import { hashCredential } from '../auth'
import { migrate, openDatabase } from '../db'
import { purgeEvents } from '../retention'
import { createSession, readSession, revokeSession } from './sessions'

// #892 T-2 / AC4. Persist protected credentials and revoke just the signed-out session.
describe.runIf(FLEET_TEST_DB)('hosted Fleet sessions', () => {
  let db: Pool
  let drop: () => Promise<void>
  const config = { sessionKey: randomBytes(32), hours: 2 }
  const identity = { githubId: 42, login: 'octo', token: 'test-oauth-token' }
  const now = new Date('2027-01-02T08:00:00Z')

  beforeAll(async () => {
    const created = await createTestDatabase()
    drop = created.drop
    db = openDatabase(created.url)
    await migrate(db, fileSystemService)
  })
  afterAll(async () => {
    await db.end()
    await drop()
  })

  // #893 T-1. Only the first hosted account bootstraps administration.
  it('retains the first administrator across subsequent and repeat sign-ins', async () => {
    await createSession(db, identity, config, now)
    const next = { ...identity, githubId: 7, login: 'second' }
    await Promise.all([
      createSession(db, next, config, now),
      createSession(db, identity, config, now),
    ])
    const { rows } = await db.query('SELECT login FROM users WHERE is_admin')
    expect(rows).toEqual([{ login: 'octo' }])
  })

  // #893 AC5. Even the application connection cannot rewrite the audit trail.
  it('preserves recorded grant changes', async () => {
    await createSession(db, identity, config, now)
    await db.query(
      `INSERT INTO grant_audit (actor, target, repo_key, "grant", op)
       SELECT id, id, 'foomakers/pair', 'view', 'grant' FROM users WHERE github_id = 42`,
    )
    await expect(db.query("UPDATE grant_audit SET op = 'revoke'")).rejects.toThrow()
    await expect(db.query('DELETE FROM grant_audit')).rejects.toThrow()
    expect((await db.query('SELECT op FROM grant_audit')).rows).toEqual([{ op: 'grant' }])
  })

  it('stores only the SHA-256 hash of a 32-byte ID and an encrypted GitHub token', async () => {
    const id = await createSession(db, identity, config, now)
    expect(Buffer.from(id, 'base64url')).toHaveLength(32)
    const { rows } = await db.query<{ token_enc: Buffer; expires_at: Date }>(
      'SELECT token_enc, expires_at FROM sessions WHERE id_hash = $1',
      [hashCredential(id)],
    )
    expect(rows[0]?.expires_at).toEqual(new Date('2027-01-02T10:00:00Z'))
    expect(rows[0]?.token_enc.includes(identity.token)).toBe(false)
    expect(await readSession(db, id, config.sessionKey, now)).toMatchObject(identity)
    expect(await readSession(db, id, config.sessionKey, rows[0]!.expires_at)).toBeUndefined()
  })

  it('keeps independent sessions for the same GitHub user after one logs out', async () => {
    const first = await createSession(db, identity, config, now)
    const second = await createSession(db, identity, config, now)
    const { rows } = await db.query(
      'SELECT count(DISTINCT user_id), count(DISTINCT token_enc) AS tokens FROM sessions WHERE id_hash = ANY($1)',
      [[hashCredential(first), hashCredential(second)]],
    )
    expect(rows[0]).toEqual({ count: '1', tokens: '2' })
    await revokeSession(db, first)
    expect(await readSession(db, first, config.sessionKey, now)).toBeUndefined()
    expect(await readSession(db, second, config.sessionKey, now)).toMatchObject(identity)
  })

  // #892 PR1002-04: retention removes expired credentials while preserving active sessions.
  it('purges expired sessions and retains active sessions', async () => {
    const expired = await createSession(db, identity, config, now)
    const active = await createSession(db, identity, config, new Date(now.getTime() + 60 * 60_000))
    const boundary = new Date(now.getTime() + 2 * 60 * 60_000)
    await purgeEvents(db, 30, boundary)
    const { rows } = await db.query<{ id_hash: string }>(
      'SELECT id_hash FROM sessions WHERE id_hash = ANY($1)',
      [[hashCredential(expired), hashCredential(active)]],
    )
    expect(rows.map(row => row.id_hash)).toEqual([hashCredential(active)])
  })
})
