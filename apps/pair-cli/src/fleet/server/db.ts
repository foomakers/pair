import { join, resolve } from 'path'
import { logger, type FileSystemService } from '@pair/content-ops'
import { Pool, type PoolClient } from 'pg'

// Copied beside the compiled module by postbuild.js and package-manual.sh.
const MIGRATIONS = resolve(__dirname, 'migrations')
const MIGRATION_LOCK = 882_716

export function openDatabase(url: string): Pool {
  const db = new Pool({ connectionString: url, connectionTimeoutMillis: 5_000 })
  // An idle client that loses its connection would otherwise crash the process.
  db.on('error', error => logger.warn(`Fleet database connection lost: ${error.message}`))
  return db
}

export async function inTransaction<T>(
  db: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.connect()
  let broken: Error | undefined
  // The pool drops its own listener while a client is checked out.
  const onError = (error: Error) => void (broken = error)
  client.on('error', onError)
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch((failed: Error) => (broken = failed))
    throw error
  } finally {
    client.off('error', onError)
    client.release(broken)
  }
}

/** Apply pending migrations in file order. Concurrent hubs wait on the lock. */
export async function migrate(db: Pool, fs: FileSystemService): Promise<void> {
  const files = (await fs.readdir(MIGRATIONS))
    .map(entry => entry.name)
    .filter(name => name.endsWith('.sql'))
    .sort()
  await inTransaction(db, async client => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK])
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)')
    const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations')
    const applied = new Set(rows.map(row => row.name))
    for (const name of files.filter(file => !applied.has(file))) {
      await client.query(await fs.readFile(join(MIGRATIONS, name)))
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name])
    }
  })
}
