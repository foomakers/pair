import { createHash } from 'crypto'
import type { Pool } from 'pg'
import { Refusal } from './http'

/** Credentials are random and high-entropy, so a fast hash is enough. */
export function hashCredential(credential: string): string {
  return createHash('sha256').update(credential).digest('hex')
}

export function unauthorized(): Refusal {
  return new Refusal(401, { error: 'unauthorized' })
}

export function bearer(header: string | undefined): string {
  const token = /^Bearer +(\S+)$/i.exec(header ?? '')?.[1]
  if (token === undefined) throw unauthorized()
  return token
}

/** Resolve an Authorization header to its runner ID. */
export async function authenticate(db: Pool, header: string | undefined): Promise<string> {
  const { rows } = await db.query<{ runner_id: string }>(
    'SELECT runner_id FROM runners WHERE credential_hash = $1 AND revoked_at IS NULL',
    [hashCredential(bearer(header))],
  )
  if (rows[0] === undefined) throw unauthorized()
  return rows[0].runner_id
}
