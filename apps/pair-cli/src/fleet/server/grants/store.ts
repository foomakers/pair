import type { Pool, PoolClient } from 'pg'
import type { Operator } from '../http'
import { grantPolicy, type GrantRow } from './can'

export async function loadPolicy(db: Pool, operator: Operator) {
  if (operator.mode === 'local') return grantPolicy([])
  const { rows } = await db.query<GrantRow>(
    `SELECT github_id::float8 AS "githubId", repo_key AS "repoKey", "grant"
     FROM grants JOIN users ON users.id = grants.user_id WHERE github_id = $1`,
    [operator.githubId],
  )
  return grantPolicy(rows)
}

export async function upsertUser(client: PoolClient, githubId: number, login: string) {
  // Serialize sign-ins so only the first transaction can observe an empty users table.
  await client.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE')
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO users (github_id, login, is_admin)
     VALUES ($1, $2, NOT EXISTS (SELECT FROM users))
     ON CONFLICT (github_id) DO UPDATE SET login = EXCLUDED.login
     RETURNING id`,
    [githubId, login],
  )
  return rows[0]!.id
}
