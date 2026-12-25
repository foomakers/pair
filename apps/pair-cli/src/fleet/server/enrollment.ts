import { randomBytes } from 'crypto'
import type { Pool, PoolClient } from 'pg'
import { authenticate, bearer, hashCredential } from './auth'
import { inTransaction } from './db'
import { Refusal, type Reply } from './http'

// 32 symbols without 0/O and 1/I: readable, and a byte maps to one without bias.
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const CODE_LENGTH = 8
const CODE_TTL_MS = 10 * 60_000

export async function createCode(db: Pool, now: Date): Promise<Reply> {
  const code = Array.from(randomBytes(CODE_LENGTH), byte => CODE_ALPHABET[byte % 32]).join('')
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS)
  await db.query('INSERT INTO enroll_codes (code_hash, expires_at) VALUES ($1, $2)', [
    hashCredential(code),
    expiresAt,
  ])
  return { status: 200, body: { code, expiresAt } }
}

async function refusedCode(client: PoolClient, codeHash: string): Promise<Refusal> {
  const { rows } = await client.query<{ used_at: Date | null }>(
    'SELECT used_at FROM enroll_codes WHERE code_hash = $1',
    [codeHash],
  )
  if (rows[0] === undefined) return new Refusal(401, { error: 'code-unknown' })
  return new Refusal(401, { error: rows[0].used_at === null ? 'code-expired' : 'code-used' })
}

/** One conditional update, so concurrent requests cannot both use the code. */
async function consumeCode(client: PoolClient, codeHash: string, now: Date): Promise<void> {
  const { rowCount } = await client.query(
    `UPDATE enroll_codes SET used_at = $2
     WHERE code_hash = $1 AND used_at IS NULL AND expires_at > $2`,
    [codeHash, now],
  )
  if (rowCount === 0) throw await refusedCode(client, codeHash)
}

/** Exchange a one-time code for a runner credential. The hub keeps only its hash. */
export async function enroll(db: Pool, header: string | undefined, now: Date): Promise<Reply> {
  const codeHash = hashCredential(bearer(header))
  const runnerId = `rnr_${randomBytes(8).toString('hex')}`
  const credential = randomBytes(32).toString('base64url')
  // One transaction: a failed insert does not burn the code.
  await inTransaction(db, async client => {
    await consumeCode(client, codeHash, now)
    await client.query('INSERT INTO runners (runner_id, credential_hash) VALUES ($1, $2)', [
      runnerId,
      hashCredential(credential),
    ])
  })
  return { status: 200, body: { runnerId, credential } }
}

export async function revokeSelf(db: Pool, header: string | undefined, now: Date): Promise<Reply> {
  const runnerId = await authenticate(db, header)
  await db.query('UPDATE runners SET revoked_at = $2 WHERE runner_id = $1', [runnerId, now])
  return { status: 200, body: { runnerId } }
}
