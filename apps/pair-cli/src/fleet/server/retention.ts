import { logger } from '@pair/content-ops'
import type { Pool } from 'pg'

const DAY_MS = 86_400_000
const CHECK_EVERY_MS = 3_600_000

/** Delete events received before the retention window. Projections and cursors stay. */
export async function purgeEvents(db: Pool, retentionDays: number, now: Date): Promise<number> {
  const before = new Date(now.getTime() - retentionDays * DAY_MS)
  await db.query('DELETE FROM sessions WHERE expires_at <= $1', [now])
  await db.query('DELETE FROM log_cache WHERE acquired_at < $1', [before])
  await db.query('DELETE FROM log_requests WHERE expires_at <= clock_timestamp()')
  await db.query('DELETE FROM rejected_types WHERE received_at < $1', [before])
  const { rowCount } = await db.query('DELETE FROM events WHERE received_at < $1', [before])
  return rowCount ?? 0
}

/** Purge now and every hour. Returns the function that stops it. */
export function startRetention(db: Pool, retentionDays: number): () => void {
  const purge = () =>
    void purgeEvents(db, retentionDays, new Date()).catch((error: Error) =>
      logger.warn(`Fleet retention failed, retrying in an hour: ${error.message}`),
    )
  purge()
  const timer = setInterval(purge, CHECK_EVERY_MS)
  return () => clearInterval(timer)
}
