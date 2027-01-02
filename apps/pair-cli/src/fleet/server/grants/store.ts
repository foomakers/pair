import type { PoolClient } from 'pg'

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
