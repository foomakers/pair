import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { fileSystemService } from '@pair/content-ops'
import { next, record, recordStep, requireState, start, UNKNOWN_TOKENS } from '@pair/workflows'
import type { FleetEvent, FleetEventType } from '../../fleet/protocol'
import { createFleetServer, migrate, openDatabase } from '../../fleet/server'
import { CLI_ENTRY } from '../../test-utils/cli-entry'
import { createTestDatabase, FLEET_TEST_DB } from '../../test-utils/fleet-db'
import { handleFleetCommand, parseFleetCommand } from './index'

const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } =
  fileSystemService
const packageRoot = join(__dirname, '../../..')
const runId = 'quick-885'
const workflow = `version: 1
name: quick
steps:
  inspect:
    kind: generic
    skill: inspect
    escalate: { needs-decision: stop }
`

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
  const openRun = async (root: string) => {
    const run = {
      files: fileSystemService,
      dir: join(root, '.pair/working/runs', runId),
      telemetryRoot: join(root, '.pair/working/telemetry'),
    }
    await start(run, { text: workflow, file: 'quick.yaml' }, { card: '885' })
    await next(run)
    return run
  }
  // The hub stores raw events but does not expose them through its read API.
  const events = async <Type extends FleetEventType>(type: Type) => {
    const { rows } = await db.query<{ doc: FleetEvent<Type> }>(
      "SELECT doc FROM events WHERE doc->>'type' = $1 ORDER BY seq",
      [type],
    )
    return rows.map(({ doc }) => doc)
  }
  const hubRuns = async (name: string) => {
    const response = await fetch(`${hub}/v1/repos/${encodeURIComponent(name)}/runs`)
    expect(response.status).toBe(200)
    return ((await response.json()) as { runs: unknown[] }).runs
  }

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

  // #885 T-3 AC2 and read-only migration, with no telemetry ledger.
  it('delivers a redacted step.parked within five seconds without rewriting legacy state', async () => {
    await online(cli(['start', '--repo', repo]))
    const run = await openRun(repo)
    const state = requireState(run)
    await vi.waitFor(
      async () =>
        expect(await events('pair.fleet.v1.step.started')).toMatchObject([
          { pairrun: runId, data: { step: 'inspect' } },
        ]),
      { timeout: 7_000 },
    )

    const parked = JSON.stringify({
      ...state,
      steps: {
        inspect: { state: 'needs-human', executions: 1, reason: 'Rejected ghp_FleetTestExample' },
      },
    })
    const stateFile = join(run.dir, 'state.json')
    writeFileSync(stateFile, parked)
    await vi.waitFor(
      async () =>
        expect(await events('pair.fleet.v1.step.parked')).toMatchObject([
          {
            pairrepo: 'foomakers/pair',
            pairrun: runId,
            pairinstance: state.instanceId,
            data: {
              step: 'inspect',
              state: 'needs-decision',
              reason: 'Rejected [REDACTED:github-token]',
            },
          },
        ]),
      { timeout: 5_000 },
    )
    expect(readFileSync(stateFile)).toBe(parked)
  }, 60_000)

  // #885 T-3 AC3: retained ledger offsets survive a Fleet process restart.
  it('delivers each telemetry row once across a runner restart', async () => {
    const first = cli(['start', '--repo', repo])
    await online(first)
    const run = await openRun(repo)
    const append = (durationMs: number) =>
      recordStep(run, {
        step: { id: 'inspect', kind: 'generic', uses: 'inspect', attempt: 1 },
        host: 'pair-run',
        settings: { engine: 'claude' },
        startedAt: new Date('2026-01-01T00:00:00Z'),
        durationMs,
        tokens: UNKNOWN_TOKENS,
        status: 'ok',
      })
    const row = (durationMs: number) => ({
      pairrepo: 'foomakers/pair',
      pairrun: runId,
      pairinstance: requireState(run).instanceId,
      data: { type: 'step', step: 'inspect', durationMs },
    })
    await append(100)
    await vi.waitFor(
      async () => expect(await events('pair.fleet.v1.telemetry.row')).toMatchObject([row(100)]),
      { timeout: 7_000 },
    )
    expect(await cli(['stop']).exit).toBe(0)
    expect(await first.exit).toBe(0)

    const second = cli(['start', '--repo', repo])
    await online(second)
    await append(200)
    await vi.waitFor(
      async () =>
        expect(await events('pair.fleet.v1.telemetry.row')).toMatchObject([row(100), row(200)]),
      { timeout: 7_000 },
    )
    expect(await cli(['stop']).exit).toBe(0)
    expect(await second.exit).toBe(0)
    expect(await events('pair.fleet.v1.telemetry.row')).toMatchObject([row(100), row(200)])
  }, 60_000)

  // #885 T-3 AC6/AC7: CLI and session state share the format, with repo-scoped identities.
  it('keeps CLI and session runs with the same ID separate when one state file is partial', async () => {
    const first = cli(['start', '--repo', repo])
    await online(first)
    expect(await cli(['stop']).exit).toBe(0)
    expect(await first.exit).toBe(0)

    const other = newRepo('git@github.com:foomakers/kb.git')
    await online(cli(['start', '--repo', other]))
    const cliRun = await openRun(repo)
    const sessionRun = await openRun(other)
    const runnerId = (await runner())!['runnerId']
    const cliView = {
      runnerId,
      repo: 'foomakers/pair',
      runId,
      instanceId: requireState(cliRun).instanceId,
    }
    const sessionView = {
      runnerId,
      repo: 'foomakers/kb',
      runId,
      instanceId: requireState(sessionRun).instanceId,
    }
    const runningStep = { steps: [{ step: 'inspect', state: 'running' }] }
    await vi.waitFor(
      async () => {
        expect(await hubRuns('foomakers/pair')).toMatchObject([{ ...cliView, ...runningStep }])
        expect(await hubRuns('foomakers/kb')).toMatchObject([{ ...sessionView, ...runningStep }])
      },
      { timeout: 7_000 },
    )

    const stateFile = join(cliRun.dir, 'state.json')
    const original = readFileSync(stateFile)
    const partial = '{"schemaVersion":1,"steps":'
    writeFileSync(stateFile, partial)
    await record(
      sessionRun,
      'inspect',
      { status: 'ok', summary: 'Session ran' },
      { host: 'session' },
    )
    await vi.waitFor(
      async () => {
        expect(await hubRuns('foomakers/kb')).toMatchObject([
          { ...sessionView, steps: [{ step: 'inspect', state: 'ok', summary: 'Session ran' }] },
        ])
      },
      { timeout: 7_000 },
    )
    expect(await hubRuns('foomakers/pair')).toMatchObject([{ ...cliView, ...runningStep }])
    expect(readFileSync(stateFile)).toBe(partial)

    writeFileSync(stateFile, original)
    await record(cliRun, 'inspect', { status: 'ok', summary: 'CLI ran' }, { host: 'pair-run' })
    await vi.waitFor(
      async () => {
        expect(await hubRuns('foomakers/pair')).toMatchObject([
          { ...cliView, steps: [{ step: 'inspect', state: 'ok', summary: 'CLI ran' }] },
        ])
      },
      { timeout: 7_000 },
    )
  }, 60_000)
})
