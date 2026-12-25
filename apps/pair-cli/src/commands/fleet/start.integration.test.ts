import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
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
    const first = cli(['start'])
    await online(first)
    const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json')))
    expect(await runner()).toMatchObject({
      state: 'online',
      cliVersion: version,
      protocol: [1],
      engines: expect.any(Array),
    })

    const second = cli(['start'])
    expect(await second.exit).toBe(1)
    expect(second.output()).toContain(`already running (PID ${first.child.pid})`)
    expect(readFileSync(pidFile()).trim()).toBe(String(first.child.pid))
  }, 60_000)

  it('exits when the hub refuses the second process of the same runner', async () => {
    const first = cli(['start'])
    await online(first)
    const boot = (await runner())!['bootId']
    const other = newHome()
    mkdirSync(join(other, '.pair/fleet'), { recursive: true })
    writeFileSync(connectionFile(other), readFileSync(connectionFile()))

    const second = cli(['start'], other)
    expect(await second.exit).toBe(1)
    expect(second.output()).toMatch(/another Fleet process/i)
    expect(existsSync(pidFile(other))).toBe(false)
    expect(await runner()).toMatchObject({ state: 'online', bootId: boot })
  }, 60_000)

  it('starts again after SIGKILL once the hub sees the old process offline', async () => {
    const killed = cli(['start'])
    await online(killed)
    killed.child.kill('SIGKILL')
    await killed.exit
    expect(existsSync(pidFile())).toBe(true)
    clockOffset = 61_000
    expect(await runner()).toMatchObject({ state: 'stale' })
    clockOffset = 181_000
    expect(await runner()).toMatchObject({ state: 'offline' })

    const next = cli(['start'])
    await online(next)
    expect(readFileSync(pidFile()).trim()).toBe(String(next.child.pid))
    expect(await runner()).toMatchObject({ state: 'online' })
  }, 60_000)

  it('SIGTERM puts the machine offline at once and exits 0', async () => {
    const started = cli(['start'])
    await online(started)
    started.child.kill('SIGTERM')
    expect(await started.exit).toBe(0)
    expect(await runner()).toMatchObject({ state: 'offline', bye: true })
    expect(existsSync(pidFile())).toBe(false)
  }, 60_000)

  it('start fails on a machine that is not connected and suggests `fleet connect`', async () => {
    const started = cli(['start'], newHome())
    expect(await started.exit).toBe(1)
    expect(started.output()).toMatch(/fleet connect/)
  }, 60_000)
})
