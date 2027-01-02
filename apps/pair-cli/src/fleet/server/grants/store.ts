import type { Pool, PoolClient } from 'pg'
import { inTransaction } from '../db'
import { Refusal, type Operator } from '../http'
import { grantPolicy, type Grant, type GrantRow } from './can'

export async function repoKeys(db: Pool, scope: 'observed' | 'admin') {
  const retained =
    scope === 'admin'
      ? 'UNION SELECT repo_key FROM grants UNION SELECT repo_key FROM grant_audit WHERE repo_key IS NOT NULL'
      : ''
  const { rows } = await db.query<{ repo: string }>(
    `SELECT jsonb_array_elements_text(doc->'repos') AS repo FROM presence
     UNION SELECT repo FROM runs
     UNION SELECT repo FROM events WHERE repo <> ''
     ${retained} ORDER BY repo`,
  )
  return rows.map(row => row.repo)
}

export async function loadPolicy(db: Pool, operator: Operator) {
  if (operator.mode === 'local') return grantPolicy([])
  const { rows } = await db.query<GrantRow>(
    `SELECT github_id::float8 AS "githubId", repo_key AS "repoKey", "grant"
     FROM grants JOIN users ON users.id = grants.user_id WHERE github_id = $1`,
    [operator.githubId],
  )
  return grantPolicy(rows)
}

// Serialize first sign-in and grant changes, including concurrent admin removals.
function lockUsers(client: PoolClient) {
  return client.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE')
}

export async function upsertUser(client: PoolClient, githubId: number, login: string) {
  await lockUsers(client)
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO users (github_id, login, is_admin)
     VALUES ($1, $2, NOT EXISTS (SELECT FROM users))
     ON CONFLICT (github_id) DO UPDATE SET login = EXCLUDED.login
     RETURNING id`,
    [githubId, login],
  )
  return rows[0]!.id
}

export async function account(db: Pool | PoolClient, githubId: number) {
  const { rows } = await db.query<{ id: string; admin: boolean }>(
    'SELECT id, is_admin AS admin FROM users WHERE github_id = $1',
    [githubId],
  )
  return rows[0]
}

export async function settings(db: Pool, repo: string) {
  const users = await db.query(
    `SELECT github_id::float8 AS "githubId", login, is_admin AS admin,
       ARRAY(SELECT "grant" FROM grants WHERE user_id = users.id AND repo_key = $1 ORDER BY "grant") AS grants
     FROM users ORDER BY login`,
    [repo],
  )
  const audit = await db.query(
    `SELECT a.login AS actor, a.github_id::float8 AS "actorGithubId",
            t.login AS target, t.github_id::float8 AS "targetGithubId", "grant", op, at
     FROM grant_audit JOIN users a ON actor = a.id JOIN users t ON target = t.id
     WHERE repo_key = $1 ORDER BY at DESC`,
    [repo],
  )
  return { users: users.rows, audit: audit.rows }
}

export interface Change {
  githubId: number
  grant: Grant | 'admin'
  repo: string | null
}

async function setAdmin(client: PoolClient, target: string, enabled: boolean) {
  if (!enabled) {
    const others = await client.query('SELECT 1 FROM users WHERE is_admin AND id <> $1 LIMIT 1', [
      target,
    ])
    if (!others.rowCount) throw new Refusal(409, { error: 'last-admin' })
  }
  return client.query('UPDATE users SET is_admin = $2 WHERE id = $1 AND is_admin <> $2', [
    target,
    enabled,
  ])
}

export async function changeGrant(db: Pool, actorId: number, change: Change, enabled: boolean) {
  const { githubId, repo, grant } = change
  await inTransaction(db, async client => {
    await lockUsers(client)
    const actor = await account(client, actorId)
    if (!actor?.admin) throw new Refusal(403, { error: 'forbidden' })
    const target = await account(client, githubId)
    if (!target) throw new Refusal(404, { error: 'not-found' })

    const result =
      grant === 'admin'
        ? await setAdmin(client, target.id, enabled)
        : await client.query(
            enabled
              ? 'INSERT INTO grants (user_id, repo_key, "grant") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING'
              : 'DELETE FROM grants WHERE user_id = $1 AND repo_key = $2 AND "grant" = $3',
            [target.id, repo, grant],
          )
    if (result.rowCount) {
      await client.query(
        `INSERT INTO grant_audit (actor, target, repo_key, "grant", op) VALUES ($1,$2,$3,$4,$5)`,
        [actor.id, target.id, repo, grant, enabled ? 'grant' : 'revoke'],
      )
    }
  })
}
