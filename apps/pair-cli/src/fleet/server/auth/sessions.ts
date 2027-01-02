import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { Pool } from 'pg'
import { hashCredential } from '../auth'
import type { HostedAccess } from '../config'

interface User {
  githubId: number
  login: string
}

export interface Session extends User {
  token: string
}

interface SessionRow extends User {
  tokenEnc: Buffer
  expiresAt: Date
}

const IV_BYTES = 12
const TAG_BYTES = 16

export function sealToken(token: string, key: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  return Buffer.concat([iv, cipher.update(token), cipher.final(), cipher.getAuthTag()])
}

export function openSession(row: SessionRow, key: Buffer, now: Date): Session | undefined {
  if (row.expiresAt <= now) return undefined
  const { tokenEnc, githubId, login } = row
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, tokenEnc.subarray(0, IV_BYTES), {
      authTagLength: TAG_BYTES,
    })
    decipher.setAuthTag(tokenEnc.subarray(-TAG_BYTES))
    const token = Buffer.concat([
      decipher.update(tokenEnc.subarray(IV_BYTES, -TAG_BYTES)),
      decipher.final(),
    ])
    return { githubId, login, token: token.toString() }
  } catch {
    return undefined
  }
}

export async function createSession(
  db: Pool,
  session: Session,
  config: Pick<HostedAccess, 'sessionKey' | 'hours'>,
  now = new Date(),
): Promise<string> {
  const id = randomBytes(32).toString('base64url')
  const expiresAt = new Date(now.getTime() + config.hours * 3_600_000)
  await db.query(
    `WITH account AS (
       INSERT INTO users (github_id, login) VALUES ($1, $2)
       ON CONFLICT (github_id) DO UPDATE SET login = EXCLUDED.login
       RETURNING id
     )
     INSERT INTO sessions (id_hash, user_id, token_enc, expires_at)
     SELECT $3, id, $4, $5 FROM account`,
    [
      session.githubId,
      session.login,
      hashCredential(id),
      sealToken(session.token, config.sessionKey),
      expiresAt,
    ],
  )
  return id
}

export async function readSession(
  db: Pool,
  id: string,
  key: Buffer,
  now = new Date(),
): Promise<Session | undefined> {
  const { rows } = await db.query<SessionRow>(
    `SELECT github_id::float8 AS "githubId", login, token_enc AS "tokenEnc", expires_at AS "expiresAt"
     FROM sessions JOIN users ON users.id = sessions.user_id
     WHERE id_hash = $1`,
    [hashCredential(id)],
  )
  return rows[0] && openSession(rows[0], key, now)
}

export async function revokeSession(db: Pool, id: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE id_hash = $1', [hashCredential(id)])
}
