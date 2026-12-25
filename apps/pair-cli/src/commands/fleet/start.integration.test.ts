import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { fileSystemService } from '@pair/content-ops'
import { createFleetServer, migrate, openDatabase } from '../../fleet/server'
import { CLI_ENTRY } from '../../test-utils/cli-entry'
import { createTestDatabase, FLEET_TEST_DB } from '../../test-utils/fleet-db'
import { handleFleetCommand, parseFleetCommand } from './index'

const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } =
  fileSystemService
const packageRoot = join(__dirname, '../../..')

interface Cli {
  readonly child: ChildProcess
  readonly output: () => string
  readonly exit: Promise<number | null>
}

// #884: `fleet start`, `stop` and `status` as real processes against a real hub
describe.skipIf(!FLEET_TEST_DB)('pair-cli fleet runner', () => {
  let drop: () => Promise<void>
  let db: Pool
  let server: Server
  let hub: string
  let clockOffset: number
  let homes: string[]
  let home: string
  let repo: string
  let running: Cli[]

  const newHome = () => {
    const path = mkdtempSync(join(tmpdir(), 'pair-fleet-'))
    homes.push(path)
    return path
  }
  const cli = (args: readonly string[], at = home): Cli => {
    const child = spawn('node', [...CLI_ENTRY, 'fleet', ...args], {
      cwd: packageRoot,
      env: { ...process.env, HOME: at },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => (output += data))
    const process_ = {
      child,
      output: () => output,
      exit: new Promise<number | null>(resolve => child.on('close', resolve)),
    }
    running.push(process_)
    return process_
  }
  /** A repository that uses pair, with an `origin` unless told otherwise. */
  const newRepo = (origin?: string) => {
    const path = newHome()
    mkdirSync(join(path, '.pair/fleet'), { recursive: true })
    execFileSync('git', ['init', '-q', path])
    if (origin) execFileSync('git', ['-C', path, 'remote', 'add', 'origin', origin])
    return path
  }
  const online = (process_: Cli) =>
    Promise.race([
      vi.waitFor(() => expect(process_.output()).toMatch(/online/i), { timeout: 20_000 }),
      process_.exit.then(code => {
        throw new Error(`exited with ${code}: ${process_.output()}`)
      }),
    ])
  const runner = async () =>
    ((await (await fetch(`${hub}/v1/runners`)).json()) as { runners: Record<string, unknown>[] })
      .runners[0]
  const status = async (at = home) => {
    const shown = cli(['status', '--json'], at)
    expect(await shown.exit).toBe(0)
    return JSON.parse(shown.output()) as Record<string, unknown>
  }
  const pidFile = (at = home) => join(at, '.pair/fleet/fleet.pid')
  const connectionFile = (at = home) => join(at, '.pair/fleet/connection.json')

  beforeAll(async () => {
    const created = await createTestDatabase()
    drop = created.drop
    db = openDatabase(created.url)
    await migrate(db, fileSystemService)
    server = createFleetServer({ db, now: () => new Date(Date.now() + clockOffset) })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    hub = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise(resolve => server.close(resolve))
    await db.end()
    await drop()
  })
  beforeEach(async () => {
    clockOffset = 0
    homes = []
    running = []
    home = newHome()
    repo = newRepo('https://user:s3cret@github.com/foomakers/pair.git')
    await db.query('TRUNCATE enroll_codes, runners CASCADE')
    // Connect in process: enrollment has its own tests.
    vi.stubEnv('HOME', home)
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation(line => void lines.push(String(line)))
    const run = (action: string, options: Parameters<typeof parseFleetCommand>[0]) =>
      handleFleetCommand(
        parseFleetCommand(options, [action]),
        { ...fileSystemService, currentWorkingDirectory: () => home },
        { version: '0.0.0' },
      )
    await run('code', { port: new URL(hub).port })
    await run('connect', { hub, code: /Code: (\w+)/.exec(lines.join('\n'))![1]! })
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })
  afterEach(async () => {
    for (const { child } of running) child.kill('SIGKILL')
    await Promise.all(running.map(({ exit }) => exit))
    for (const path of homes) rmSync(path, { recursive: true, force: true })
  })

  it('start puts the machine online and refuses a second local process', async () => {
    const first = cli(['start', '--repo', repo])
    await online(first)
    const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json')))
    expect(await runner()).toMatchObject({
      state: 'online',
      cliVersion: version,
      protocol: [1],
      engines: expect.any(Array),
      repos: ['foomakers/pair'],
    })

    const second = cli(['start', '--repo', repo])
    expect(await second.exit).toBe(1)
    expect(second.output()).toContain(`already running (PID ${first.child.pid})`)
    expect(readFileSync(pidFile()).trim()).toBe(String(first.child.pid))
  }, 60_000)

  it('exits when the hub refuses the second process of the same runner', async () => {
    const first = cli(['start', '--repo', repo])
    await online(first)
    const boot = (await runner())!['bootId']
    const other = newHome()
    mkdirSync(join(other, '.pair/fleet'), { recursive: true })
    writeFileSync(connectionFile(other), readFileSync(connectionFile()))

    const second = cli(['start', '--repo', repo], other)
    expect(await second.exit).toBe(1)
    expect(second.output()).toMatch(/another Fleet process/i)
    expect(existsSync(pidFile(other))).toBe(false)
    expect(await runner()).toMatchObject({ state: 'online', bootId: boot })
    expect(await status(other)).toMatchObject({
      pid: null,
      status: 'rejected',
      detail: expect.stringMatching(/another Fleet process/i),
    })
  }, 60_000)

  it('starts again after SIGKILL once the hub sees the old process offline', async () => {
    const killed = cli(['start', '--repo', repo])
    await online(killed)
    killed.child.kill('SIGKILL')
    await killed.exit
    expect(existsSync(pidFile())).toBe(true)
    clockOffset = 61_000
    expect(await runner()).toMatchObject({ state: 'stale' })
    clockOffset = 181_000
    expect(await runner()).toMatchObject({ state: 'offline' })

    const next = cli(['start', '--repo', repo])
    await online(next)
    expect(readFileSync(pidFile()).trim()).toBe(String(next.child.pid))
    expect(await runner()).toMatchObject({ state: 'online' })
  }, 60_000)

  // AC4, AC5
  it('stop puts the machine offline at once and ends the process', async () => {
    const started = cli(['start', '--repo', repo])
    await online(started)
    expect(await status()).toMatchObject({
      pid: started.child.pid,
      status: 'online',
      bootId: (await runner())!['bootId'],
      lastAck: { seq: 1 },
      repos: [{ repo: 'foomakers/pair' }],
    })

    expect(await cli(['stop']).exit).toBe(0)
    expect(await started.exit).toBe(0)
    expect(await runner()).toMatchObject({ state: 'offline', bye: true })
    expect(existsSync(pidFile())).toBe(false)
    expect(await status()).toMatchObject({ pid: null, status: 'stopped', lastAck: { seq: 2 } })
  }, 60_000)

  // #884 F-1
  it('start puts the machine back online on a hub restored from a backup', async () => {
    const first = cli(['start', '--repo', repo])
    await online(first)
    expect(await cli(['stop']).exit).toBe(0)
    // A backup from before the hello: the hub then received only the bye, with sequence 2.
    await db.query('DELETE FROM events WHERE seq = 1')
    await db.query('UPDATE runners SET acked_seq = 0')

    await online(cli(['start', '--repo', repo]))
    expect(await runner()).toMatchObject({ state: 'online' })
    expect(await status()).toMatchObject({ status: 'online', lastAck: { seq: 3 } })
  }, 60_000)

  it('stop succeeds when no process runs, even with a stale PID file', async () => {
    writeFileSync(pidFile(), '99999999\n')
    const stopped = cli(['stop'])
    expect(await stopped.exit).toBe(0)
    expect(stopped.output()).toMatch(/not running/i)
  }, 60_000)

  it('start fails on a machine that is not connected and suggests `fleet connect`', async () => {
    const started = cli(['start', '--repo', repo], newHome())
    expect(await started.exit).toBe(1)
    expect(started.output()).toMatch(/fleet connect/)
  }, 60_000)

  // AC6
  it('follows every repository added so far and hides their Fleet settings from git', async () => {
    const first = cli(['start', '--repo', repo])
    await online(first)
    first.child.kill('SIGTERM')
    await first.exit

    const other = newRepo('git@github.com:foomakers/kb.git')
    const second = cli(['start', '--repo', other])
    await online(second)
    expect(await runner()).toMatchObject({ repos: ['foomakers/pair', 'foomakers/kb'] })
    expect(readFileSync(join(other, '.gitignore'))).toBe('.pair/fleet/\n')
    expect(first.output() + second.output()).not.toContain('s3cret')
  }, 60_000)

  it('start fails without a remote and contacts no hub', async () => {
    const started = cli(['start', '--repo', newRepo()])
    expect(await started.exit).toBe(1)
    expect(started.output()).toMatch(/no `origin` remote/)
    expect(await runner()).toMatchObject({ state: 'offline', lastContact: null })
    expect(existsSync(pidFile())).toBe(false)
  }, 60_000)

  // Fleet reference: startup validates the project redaction patterns before sending events.
  it('start fails on invalid redaction patterns of a followed repository', async () => {
    writeFileSync(join(repo, '.pair/fleet/redaction.json'), '{')
    const started = cli(['start', '--repo', repo])
    expect(await started.exit).toBe(1)
    expect(started.output()).toMatch(/redaction\.json: invalid JSON/)
    expect(await runner()).toMatchObject({ state: 'offline', lastContact: null })
  }, 60_000)
})
