import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { CLI_ENTRY } from '../../test-utils/cli-entry'
import { createTestDatabase, FLEET_TEST_DB } from '../../test-utils/fleet-db'

// #882 T-2: `fleet server --db ... --port 0` as a real process
describe.skipIf(!FLEET_TEST_DB)('pair-cli fleet server (process)', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>
  beforeAll(async () => {
    db = await createTestDatabase()
  })
  afterAll(async () => db.drop())

  it('serves /health on the printed URL and exits 0 on SIGTERM', async () => {
    const child = spawn('node', [...CLI_ENTRY, 'fleet', 'server', '--db', db.url, '--port', '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const exit = new Promise<number | null>(r => child.on('close', r))
    const url = await new Promise<string>((resolve, reject) => {
      let out = ''
      child.stdout.on('data', d => {
        out += d
        const m = out.match(/Fleet hub listening on (http:\/\/127\.0\.0\.1:\d+)/)
        if (m?.[1]) resolve(m[1])
      })
      child.on('close', () => reject(new Error(`exited early: ${out}`)))
    }).catch(e => {
      child.kill('SIGKILL')
      throw e
    })
    const res = await fetch(`${url}/health`)
    child.kill('SIGTERM')
    expect(res.status).toBe(200)
    expect(await exit).toBe(0)
  }, 30_000)
})
