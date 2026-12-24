import { Pool } from 'pg'
import { randomUUID } from 'node:crypto'

export const FLEET_TEST_DB = process.env['PAIR_FLEET_TEST_DB']

/** Creates a throwaway database next to PAIR_FLEET_TEST_DB; `drop` removes it. */
export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const admin = new Pool({ connectionString: FLEET_TEST_DB, max: 1 })
  const name = `fleet_test_${randomUUID().replace(/-/g, '')}`
  await admin.query(`CREATE DATABASE ${name}`)
  const url = new URL(FLEET_TEST_DB as string)
  url.pathname = `/${name}`
  return {
    url: url.toString(),
    drop: async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await admin.end()
    },
  }
}
