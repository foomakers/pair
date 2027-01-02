import { describe, expect, it } from 'vitest'
import type { FileSystemService } from '@pair/content-ops'
import type { Pool } from 'pg'
import { migrate } from './db'

const MIGRATIONS = ['010-b.sql', '002-a.sql', '100-c.sql', 'README.md']
const ORDER = ['002-a.sql', '010-b.sql', '100-c.sql']

// #892 T-2: existing hubs upgrade to hosted sessions without replaying earlier SQL.
const applied = ['001-init.sql', '002-enrollment.sql', '003-logs.sql']
const sessions = '004-sessions.sql'
// #893 T-1: grants depend on the users table created by hosted sessions.
const hosted = [...applied, sessions]
const grants = '005-grants.sql'
const fresh = [...hosted, grants]

// #882 ADR-046 Storage: numbered migrations apply in name order; readdir order is platform-specific
describe('migrate', () => {
  it.each([
    { platform: 'linux', names: MIGRATIONS, previous: [], expected: ORDER },
    { platform: 'darwin', names: [...MIGRATIONS].sort(), previous: [], expected: ORDER },
    { platform: 'linux', names: [sessions, ...applied], previous: applied, expected: [sessions] },
    { platform: 'darwin', names: [...applied, sessions], previous: applied, expected: [sessions] },
    { platform: 'linux', names: [grants, ...hosted], previous: [], expected: fresh },
    { platform: 'darwin', names: fresh, previous: [], expected: fresh },
    { platform: 'linux', names: [grants, ...hosted], previous: hosted, expected: [grants] },
    { platform: 'darwin', names: fresh, previous: hosted, expected: [grants] },
  ])('applies only $expected on $platform', async ({ names, previous, expected }) => {
    const read: string[] = []
    const ran: string[] = []
    const fs = {
      readdir: async () => names.map(name => ({ name })),
      readFile: async (path: string) => {
        const name = path.split('/').pop()!
        read.push(name)
        return `-- ${name}`
      },
    } as unknown as FileSystemService
    const client = {
      on: () => undefined,
      off: () => undefined,
      release: () => undefined,
      query: async (sql: unknown, params?: string[]) => {
        if (typeof sql === 'string' && sql.startsWith('SELECT name'))
          return { rows: previous.map(name => ({ name })) }
        if (typeof sql === 'string' && sql.startsWith('-- ')) ran.push(sql.slice(3))
        return { rows: [], params }
      },
    }
    const db = { connect: async () => client } as unknown as Pool

    await migrate(db, fs)

    expect(ran).toEqual(expected)
    expect(read).toEqual(expected)
    expect(read).not.toContain('README.md')
  })
})
