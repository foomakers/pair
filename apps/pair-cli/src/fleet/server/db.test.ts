import { describe, expect, it } from 'vitest'
import type { FileSystemService } from '@pair/content-ops'
import type { Pool } from 'pg'
import { migrate } from './db'

const MIGRATIONS = ['010-b.sql', '002-a.sql', '100-c.sql', 'README.md']
const ORDER = ['002-a.sql', '010-b.sql', '100-c.sql']

// #882 ADR-046 Storage: numbered migrations apply in name order; readdir order is platform-specific
describe('migrate', () => {
  it.each([
    { platform: 'linux', names: MIGRATIONS },
    { platform: 'darwin', names: [...MIGRATIONS].sort() },
  ])('applies migrations in name order when readdir is $platform order', async ({ names }) => {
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
        if (typeof sql === 'string' && sql.startsWith('SELECT name')) return { rows: [] }
        if (typeof sql === 'string' && sql.startsWith('-- ')) ran.push(sql.slice(3))
        return { rows: [], params }
      },
    }
    const db = { connect: async () => client } as unknown as Pool

    await migrate(db, fs)

    expect(ran).toEqual(ORDER)
    expect(read).not.toContain('README.md')
  })
})
