import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { fileSystemService, type FileSystemService } from '@pair/content-ops'
import { handleFleetCommand, parseFleetCommand } from './index'
import { createFleetServer, migrate, openDatabase } from '../../fleet/server'
import { hashCredential } from '../../fleet/server/auth'
import { createTestDatabase, FLEET_TEST_DB } from '../../test-utils/fleet-db'

const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } =
  fileSystemService

const listen = (server: Server) =>
  new Promise<number>(r =>
    server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)),
  )
const close = (server: Server) => new Promise(r => server.close(r))

// #883: `fleet code`, `connect` and `leave` against a real hub (AC1-AC5)
describe.skipIf(!FLEET_TEST_DB)('pair-cli fleet enrollment', () => {
  let drop: () => Promise<void>
  let db: Pool
  let server: Server
  let port: number
  let hub: string
  let clock: Date
  let home: string
  let file: string
  let output: string[]

  const run = (
    action: string,
    options: Parameters<typeof parseFleetCommand>[0] = {},
    fs: Partial<FileSystemService> = {},
  ) =>
    handleFleetCommand(parseFleetCommand(options, [action]), {
      ...fileSystemService,
      currentWorkingDirectory: () => home,
      ...fs,
    })
  const newCode = async () => {
    await run('code', { port })
    return /\b[2-9A-HJ-NP-Z]{8}\b/.exec(output.join('\n'))![0]
  }
  const runners = async () =>
    (await db.query('SELECT runner_id, credential_hash, revoked_at FROM runners')).rows

  beforeAll(async () => {
    const created = await createTestDatabase()
    drop = created.drop
    db = openDatabase(created.url)
    await migrate(db, fileSystemService)
    server = createFleetServer({ db, now: () => clock })
    port = await listen(server)
    hub = `http://127.0.0.1:${port}`
  })
  afterAll(async () => {
    await close(server)
    await db.end()
    await drop()
  })
  beforeEach(async () => {
    clock = new Date()
    home = mkdtempSync(join(tmpdir(), 'pair-fleet-'))
    file = join(home, '.pair/fleet/connection.json')
    vi.stubEnv('HOME', home)
    output = []
    vi.spyOn(console, 'log').mockImplementation(line => void output.push(String(line)))
    await db.query('TRUNCATE enroll_codes, runners CASCADE')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('connects with a printed code and stores the credential in a 0600 file, 0700 directory', async () => {
    expect(await run('connect', { hub, code: await newCode() })).toBe(0)
    const saved = JSON.parse(readFileSync(file))
    expect(await runners()).toEqual([
      {
        runner_id: saved.runnerId,
        credential_hash: hashCredential(saved.credential),
        revoked_at: null,
      },
    ])
    expect(saved.hub).toBe(hub)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(join(home, '.pair/fleet')).mode & 0o777).toBe(0o700)
    expect(output.join('\n')).toContain(saved.runnerId)
    expect(output.join('\n')).not.toContain(saved.credential)
  })

  it.each([
    ['expired', /code-expired/],
    ['used', /code-used/],
    ['wrong', /code-unknown/],
  ])('fails with the reason and writes nothing when the code is %s', async (kind, reason) => {
    const code = await newCode()
    if (kind === 'expired') clock = new Date(clock.getTime() + 601_000)
    if (kind === 'used') await db.query('UPDATE enroll_codes SET used_at = now()')
    await expect(
      run('connect', { hub, code: kind === 'wrong' ? 'WRNGWRNG' : code }),
    ).rejects.toThrow(reason)
    expect(existsSync(file)).toBe(false)
  })

  it('refuses a second connection, suggests `fleet leave` and keeps the first', async () => {
    await run('connect', { hub, code: await newCode() })
    const first = readFileSync(file)
    await expect(run('connect', { hub, code: await newCode() })).rejects.toThrow(/fleet leave/)
    expect(readFileSync(file)).toBe(first)
    expect(await runners()).toHaveLength(1)
  })

  it('revokes the new credential and leaves no file when permissions cannot be set', async () => {
    const code = await newCode()
    await expect(run('connect', { hub, code }, { chmod: async () => undefined })).rejects.toThrow(
      /permissions/,
    )
    expect(existsSync(file)).toBe(false)
    expect(await runners()).toEqual([expect.objectContaining({ revoked_at: expect.any(Date) })])
  })

  it.each<[string, RequestListener]>([
    // Following it could send the code to a plain HTTP host (AC6)
    ['redirects', (_, res) => res.writeHead(307, { location: `${hub}/v1/enroll` }).end()],
    ['is not a Fleet hub', (_, res) => res.end('{}')],
    ['closes the connection', req => req.socket.destroy()],
  ])('fails and writes nothing when the server %s', async (_n, answer) => {
    const code = await newCode()
    const other = createServer(answer)
    const url = `http://127.0.0.1:${await listen(other)}`
    await expect(run('connect', { hub: url, code })).rejects.toThrow(url)
    await close(other)
    expect(existsSync(file)).toBe(false)
    expect(await runners()).toEqual([])
  })

  it('hides `.pair/fleet/` settings from git status in the repository it runs in', async () => {
    const repo = join(home, 'repo')
    mkdirSync(join(repo, '.pair/fleet'), { recursive: true })
    execFileSync('git', ['init', '-q', repo])
    writeFileSync(join(repo, '.pair/fleet/redaction.json'), '{}')
    await run('connect', { hub, code: await newCode() }, { currentWorkingDirectory: () => repo })
    const status = execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: repo })
    expect(status.toString()).toBe('?? .gitignore\n')
  })

  it('writes no .gitignore outside a repository that uses pair', async () => {
    const plain = join(home, 'plain')
    execFileSync('git', ['init', '-q', plain])
    await run('connect', { hub, code: await newCode() }, { currentWorkingDirectory: () => plain })
    expect(existsSync(join(plain, '.gitignore'))).toBe(false)
  })

  it('connects with a warning when .gitignore cannot be written', async () => {
    const repo = join(home, 'repo')
    mkdirSync(join(repo, '.pair'), { recursive: true })
    execFileSync('git', ['init', '-q', repo])
    const exit = await run(
      'connect',
      { hub, code: await newCode() },
      {
        currentWorkingDirectory: () => repo,
        writeFile: async (path, content) => {
          if (path.endsWith('.gitignore')) throw new Error('EACCES')
          await fileSystemService.writeFile(path, content)
        },
      },
    )
    expect(exit).toBe(0)
    expect(existsSync(file)).toBe(true)
    expect(output.join('\n')).toMatch(/add `\.pair\/fleet\/` to .*\.gitignore.*EACCES/i)
  })

  const connected = async () => {
    await run('connect', { hub, code: await newCode() })
    output = []
    return JSON.parse(readFileSync(file)) as { runnerId: string; credential: string }
  }

  it('leave revokes the credential on the hub and removes the file', async () => {
    const { credential } = await connected()
    expect(await run('leave')).toBe(0)
    expect(existsSync(file)).toBe(false)
    const ingest = await fetch(`${hub}/v1/events`, {
      method: 'POST',
      headers: { authorization: `Bearer ${credential}` },
      body: '[]',
    })
    expect(ingest.status).toBe(401)
    expect(output.join('\n')).not.toMatch(/not confirmed/i)
  })

  it('leave treats a credential the hub already revoked as revoked', async () => {
    await connected()
    await db.query('UPDATE runners SET revoked_at = now()')
    expect(await run('leave')).toBe(0)
    expect(existsSync(file)).toBe(false)
    expect(output.join('\n')).not.toMatch(/not confirmed/i)
  })

  it('leave removes the file and names the runner to revoke when the hub is down', async () => {
    const saved = await connected()
    const closed = createServer()
    const down = `http://127.0.0.1:${await listen(closed)}`
    await close(closed)
    writeFileSync(file, JSON.stringify({ ...saved, hub: down }))
    expect(await run('leave')).toBe(0)
    expect(existsSync(file)).toBe(false)
    expect(output.join('\n')).toMatch(/revocation not confirmed/i)
    expect(output.join('\n')).toContain(saved.runnerId)
  })

  it('leave does not confirm the revocation when another server answers 200', async () => {
    const saved = await connected()
    const other = createServer((_, res) => res.end('<html>Maintenance</html>'))
    writeFileSync(
      file,
      JSON.stringify({ ...saved, hub: `http://127.0.0.1:${await listen(other)}` }),
    )
    expect(await run('leave')).toBe(0)
    await close(other)
    expect(existsSync(file)).toBe(false)
    expect(output.join('\n')).toMatch(/revocation not confirmed/i)
    expect(output.join('\n')).toContain(saved.runnerId)
  })

  it('leave removes an unreadable connection file, so the machine can connect again', async () => {
    await connected()
    writeFileSync(file, '{')
    expect(await run('leave')).toBe(0)
    expect(existsSync(file)).toBe(false)
    expect(output.join('\n')).toMatch(/revocation not confirmed/i)
  })

  it('leave fails on a machine that is not connected', async () => {
    await expect(run('leave')).rejects.toThrow(/not connected/i)
  })
})
