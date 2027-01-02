import { fileSystemService } from '@pair/content-ops'
import { expect, it } from 'vitest'
import { createTestDatabase, FLEET_TEST_DB } from '../../../test-utils/fleet-db'
import { inTransaction, migrate, openDatabase } from '../db'
import { commandGrants } from './commands'
import { changeGrant, upsertUser } from './store'

// #893 AC3. The same command must lose authorization after delivery.
it.runIf(FLEET_TEST_DB)(
  'rechecks the stored operator and repository before execution',
  async () => {
    const { url, drop } = await createTestDatabase()
    const db = openDatabase(url)
    try {
      await migrate(db, fileSystemService)
      const user = { mode: 'hosted', githubId: 42, login: 'octo' } as const
      await inTransaction(db, client => upsertUser(client, user.githubId, user.login))
      const command = { user, repoKey: 'sample/atlas', type: 'step.retry' }
      const { recheck } = commandGrants(db, async id => (id === 'retry' ? command : undefined))
      const change = { githubId: user.githubId, repo: command.repoKey, grant: 'control' } as const
      await changeGrant(db, user.githubId, change, true)
      expect(await recheck('missing')).toBe(false)
      expect(await recheck('retry')).toBe(true)
      await changeGrant(db, user.githubId, change, false)
      expect(await recheck('retry')).toBe(false)
    } finally {
      await db.end()
      await drop()
    }
  },
)
