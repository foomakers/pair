import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { fileSystemService } from '@pair/content-ops'
import { next, record, recordStep, requireState, start, UNKNOWN_TOKENS } from '@pair/workflows'
import { rememberClaudeSession } from '../../fleet/logs/active-session'
import * as fleetProtocol from '../../fleet/protocol'
import { FLEET_EXAMPLES, type FleetEnvelope } from '../../fleet/protocol'
import { openOutbox } from '../../fleet/projection/outbox'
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
const snapshotType = 'pair.fleet.v2.run.snapshot'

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
  const openRun = async (root: string, id = runId, text = workflow) => {
    const run = {
      files: fileSystemService,
      dir: join(root, '.pair/working/runs', id),
      telemetryRoot: join(root, '.pair/working/telemetry'),
    }
    await start(run, { text, file: 'quick.yaml' }, { card: '885' })
    await next(run)
    return run
  }
  // The hub stores raw events but does not expose them through its read API.
  const events = async (type: string) => {
    const { rows } = await db.query<{ doc: FleetEnvelope & { data: unknown } }>(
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

  async function logRunKey() {
    return vi.waitFor(
      async () => {
        const [run] = (await hubRuns('foomakers/pair')) as { runKey: string }[]
        expect(run?.runKey).toBeDefined()
        return run!.runKey
      },
      { timeout: 8_000 },
    )
  }

  async function fetchLog(key: string) {
    const response = await fetch(`${hub}/v1/runs/${encodeURIComponent(key)}/steps/inspect/log`)
    expect(response.status).toBe(200)
    return (await response.json()) as Record<string, unknown>
  }

  async function activeTranscript(root: string, sessionId: string, id = runId) {
    const run = await openRun(root, id)
    await rememberClaudeSession(fileSystemService, run.dir, 'inspect', sessionId)
    const file = join(home, '.claude/projects/example', `${sessionId}.jsonl`)
    const line = (content: string) =>
      JSON.stringify({ sessionId, type: 'assistant', message: { content } }) + '\n'
    return {
      settle: () => record(run, 'inspect', { status: 'ok' }, { engine: 'claude', sessionId }),
      write: (text: string) => fileSystemService.writeFile(file, line(text)),
      append: (text: string) => fileSystemService.appendFile(file, line(text)),
    }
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
    vi.restoreAllMocks()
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
      protocol: [1, 2],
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

  // #885 AC1, AC7 · FLEET-885-03
  it('projects runs from the main checkout when started in a linked worktree', async () => {
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=Fleet test',
      '-c',
      'user.email=fleet@example.test',
      'commit',
      '--allow-empty',
      '-qm',
      'initial',
    ])
    const main = execFileSync('git', ['-C', repo, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
    }).trim()
    const linked = join(newHome(), 'linked')
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '--detach', linked])
    const run = await openRun(main)
    await online(cli(['start', '--repo', linked]))
    await vi.waitFor(
      async () =>
        expect(await hubRuns('foomakers/pair')).toMatchObject([
          { runId, instanceId: requireState(run).instanceId },
        ]),
      { timeout: 5_000 },
    )
    expect(await status()).toMatchObject({ repos: [{ repo: 'foomakers/pair', path: main }] })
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

  // #885 T-4 AC1: all local runs, including unstarted steps and #880 progress, on connect.
  it('projects each local run with its frozen workflow, planned steps and exact progress on connect', async () => {
    const plan = `${workflow}  review: { kind: generic, entry: true, needs: [inspect] }
  review/checks: { kind: generic, skill: checks, group: review, needs: [review] }
  verify: { kind: generic, skill: verify, needs: [inspect] }
`
    const first = await openRun(repo, runId, plan)
    const second = await openRun(repo, 'second-885')
    await record(first, 'inspect', { status: 'ok', summary: 'Found ghp_FleetTestExample' })
    const hash = `sha256:${createHash('sha256').update(plan).digest('hex')}`
    const steps = [
      { step: 'inspect', state: 'ok', summary: 'Found [REDACTED:github-token]' },
      { step: 'review', state: 'pending' },
      { step: 'review/checks', state: 'pending' },
      { step: 'verify', state: 'pending' },
    ]
    const firstSnapshot = {
      pairrepo: 'foomakers/pair',
      pairrun: runId,
      pairinstance: requireState(first).instanceId,
      data: {
        state: 'running',
        workflow: { name: 'quick', hash },
        steps,
        progress: { done: 1, total: 3, loops: [] },
      },
    }

    await online(cli(['start', '--repo', repo]))
    await vi.waitFor(
      async () => {
        const snapshots = await events(snapshotType)
        expect(snapshots).toHaveLength(2)
        expect(snapshots).toContainEqual(
          expect.objectContaining({
            ...firstSnapshot,
            data: expect.objectContaining({
              ...firstSnapshot.data,
              steps: expect.arrayContaining(steps.map(step => expect.objectContaining(step))),
            }),
          }),
        )
        expect(snapshots).toContainEqual(
          expect.objectContaining({
            pairrepo: 'foomakers/pair',
            pairrun: 'second-885',
            pairinstance: requireState(second).instanceId,
          }),
        )
      },
      { timeout: 5_000 },
    )
    expect(await hubRuns('foomakers/pair')).toContainEqual(
      expect.objectContaining({
        runId,
        workflow: { name: 'quick', hash },
        progress: expect.objectContaining({ done: 1, total: 3 }),
      }),
    )
  }, 60_000)

  // #885 AC1, #880 · FLEET-885-04
  it('refreshes exact v2 progress when a run completes on the same connection', async () => {
    const run = await openRun(repo)
    await online(cli(['start', '--repo', repo]))
    await vi.waitFor(
      async () =>
        expect(await hubRuns('foomakers/pair')).toMatchObject([
          { runId, state: 'running', progress: { done: 0, total: 1, loops: [] } },
        ]),
      { timeout: 5_000 },
    )
    await record(run, 'inspect', { status: 'ok', summary: 'Inspection complete' })

    await vi.waitFor(
      async () =>
        expect(await hubRuns('foomakers/pair')).toMatchObject([
          {
            runId,
            state: 'done',
            progress: { done: 1, total: 1, loops: [] },
            steps: [{ step: 'inspect', state: 'ok', endedAt: expect.any(String) }],
          },
        ]),
      { timeout: 5_000 },
    )
  }, 60_000)

  // #885 AC1, AC4, AC5 · FLEET-885-02
  it.each([
    { version: 2, runs: 'with a readable run', readable: true },
    { version: 2, runs: 'after the last run was deleted', readable: false },
    { version: 1, runs: 'after the last run was deleted', readable: false },
  ])(
    'advances the protocol $version hub cursor when queued telemetry expires $runs',
    async ({ version, readable }) => {
      if (version === 1) {
        const negotiate = fleetProtocol.negotiate
        vi.spyOn(fleetProtocol, 'negotiate').mockImplementation(offered => negotiate(offered, [1]))
      }
      const run = await openRun(repo)
      const instanceId = requireState(run).instanceId
      const pairrunner = (await runner())!['runnerId'] as string
      const open = () => {
        vi.stubEnv('HOME', home)
        try {
          return openOutbox(fileSystemService, { hub, runnerId: pairrunner })
        } finally {
          vi.unstubAllEnvs()
        }
      }
      const outbox = open()
      const oldTime = Date.now() - 8 * 24 * 60 * 60 * 1000
      const [expired] = await outbox.append(
        [
          {
            ...FLEET_EXAMPLES['pair.fleet.v1.telemetry.row'],
            source: `pair-runner/${pairrunner}`,
            pairrunner,
            pairrepo: 'foomakers/pair',
            pairrun: runId,
            pairinstance: instanceId,
            time: new Date(oldTime).toISOString(),
          },
        ],
        oldTime,
      )
      expect(outbox.batch(0)).toHaveLength(1)
      if (!readable) rmSync(run.dir, { recursive: true })

      await online(cli(['start', '--repo', repo]))
      expect(open().droppedThrough).toBe(expired!.pairseq)
      expect(await events('pair.fleet.v1.telemetry.row')).toEqual([])
      await vi.waitFor(
        async () => {
          const {
            rows: [cursor],
          } = await db.query<{ ack: number }>(
            'SELECT acked_seq::int AS ack FROM runners WHERE runner_id = $1',
            [pairrunner],
          )
          expect(cursor?.ack).toBeGreaterThan(expired!.pairseq)
          const snapshots = await events(snapshotType)
          if (!readable) {
            expect(open().batch(0)).toHaveLength(0)
            expect(snapshots).toHaveLength(0)
            expect(await events('pair.fleet.v1.run.snapshot')).toHaveLength(0)
            if (version === 1) expect(await events(fleetProtocol.FLEET_V2_RESYNC)).toHaveLength(0)
            expect(await hubRuns('foomakers/pair')).toHaveLength(0)
            return
          }
          const [snapshot] = snapshots
          expect(snapshot).toMatchObject({
            pairrepo: 'foomakers/pair',
            pairrun: runId,
            pairinstance: instanceId,
            data: { state: 'running', steps: [{ step: 'inspect', state: 'running' }] },
          })
          expect(snapshot!.pairseq).toBeGreaterThan(expired!.pairseq)
          expect(cursor?.ack).toBeGreaterThanOrEqual(snapshot!.pairseq)
        },
        { timeout: 5_000 },
      )
    },
    60_000,
  )

  // #885 T-4 AC1: an existing runner resynchronizes after losing its connection.
  it('sends the current run snapshot when the same process reconnects', async () => {
    const run = await openRun(repo)
    await online(cli(['start', '--repo', repo]))
    const boot = (await runner())!['bootId']
    await vi.waitFor(
      async () =>
        expect(await hubRuns('foomakers/pair')).toMatchObject([
          { runId, steps: [{ step: 'inspect', state: 'running' }] },
        ]),
      { timeout: 5_000 },
    )

    const port = (server.address() as AddressInfo).port
    await new Promise<void>(resolve => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
    try {
      await record(run, 'inspect', { status: 'ok', summary: 'Finished offline' })
      await vi.waitFor(async () => expect(await status()).toMatchObject({ status: 'degraded' }), {
        timeout: 7_000,
      })
    } finally {
      await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
    }

    await vi.waitFor(
      async () => {
        expect(await hubRuns('foomakers/pair')).toMatchObject([
          { runId, steps: [{ step: 'inspect', state: 'ok' }] },
        ])
        expect((await events(snapshotType)).at(-1)).toMatchObject({
          pairboot: boot,
          pairrun: runId,
          data: { steps: [{ step: 'inspect', state: 'ok' }] },
        })
      },
      { timeout: 7_000 },
    )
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
  it('delivers the recorded Claude session on demand with redaction and limits (#886 AC1, AC6)', async () => {
    const id = '59722977-8479-4b66-b95f-102851807409'
    const directory = join(home, '.claude/projects/example')
    mkdirSync(directory, { recursive: true })
    const token = 'ghp_fixture_secret'
    const logLine = (content: string, sessionId = id) =>
      JSON.stringify({ type: 'user', sessionId, message: { content } })
    const transcript = [
      ...Array.from({ length: 1_000 }, () => logLine('x'.repeat(50_000))),
      logLine('foreign-session', 'other'),
      readFileSync(join(__dirname, 'fixtures/claude-2.1.358.jsonl')),
      logLine('z'.repeat(65_540) + token),
      logLine('after-oversized-record'),
      '',
    ].join('\n')
    writeFileSync(join(directory, `${id}.jsonl`), transcript)
    const run = await openRun(repo)
    await record(run, 'inspect', { status: 'ok' }, { engine: 'claude', sessionId: id })
    const process_ = cli(['start', '--repo', repo])
    await online(process_)
    const key = await logRunKey()
    const started = performance.now()
    const first = await fetchLog(key)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(first).toMatchObject({ status: 'available' })
    const text = String(first['text'])
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(5_000_000)
    expect(text).toContain('[TRUNCATED]')
    expect(text).toContain('sentinel [REDACTED:github-token]')
    expect(text).not.toContain(token)
    expect(text).not.toContain('foreign-session')
    expect(text).not.toContain('zzzz')
    expect(text).toContain('after-oversized-record') // 886-04: keep the redacted tail above 50 MB
  }, 40_000)

  it('resolves the matching checkout and its rules among duplicate clones (#886 AC1, 886-02)', async () => {
    const other = newRepo('https://github.com/foomakers/pair.git')
    writeFileSync(
      join(home, '.pair/fleet/repos.json'),
      JSON.stringify([{ path: other, repo: 'foomakers/pair' }]),
    )
    writeFileSync(
      join(repo, '.pair/fleet/redaction.json'),
      JSON.stringify({ patterns: [{ name: 'ticket', regex: 'ticket-[0-9]+' }] }),
    )
    mkdirSync(join(home, '.claude/projects/example'), { recursive: true })
    const transcript = await activeTranscript(repo, '59722977-8479-4b66-b95f-102851807409')
    await transcript.write('ticket-123 visible')
    await transcript.settle()

    await online(cli(['start', '--repo', repo]))
    expect(await fetchLog(await logRunKey())).toMatchObject({
      status: 'available',
      text: 'assistant: [REDACTED:ticket] visible\n',
    })
  }, 30_000)

  it.each([
    ['codex', '59722977-8479-4b66-b95f-102851807409', 'engine-unsupported'],
    ['claude', '../foreign', 'no-transcript'],
  ])(
    'reports %s transcript availability (#886 AC4)',
    async (engine, sessionId, reason) => {
      const run = await openRun(repo)
      await record(run, 'inspect', { status: 'ok' }, { engine, sessionId })
      const process_ = cli(['start', '--repo', repo])
      await online(process_)
      expect(await fetchLog(await logRunKey())).toEqual({ status: 'unavailable', reason })
    },
    30_000,
  )
  it('applies project rules across records before publishing a settled live capture (#886 AC6, 886-01)', async () => {
    writeFileSync(join(repo, '.pair/fleet/settings.json'), '{"live":true}')
    writeFileSync(
      join(repo, '.pair/fleet/redaction.json'),
      JSON.stringify({
        patterns: [{ name: 'sk-example', regex: 'sample-[0-9]+\\nassistant: continued' }],
      }),
    )
    mkdirSync(join(home, '.claude/projects/example'), { recursive: true })
    const process_ = cli(['start', '--repo', repo])
    await online(process_)
    const live = await activeTranscript(repo, '59722977-8479-4b66-b95f-102851807409')
    await live.write('sample-123')
    await logRunKey()
    await live.append('continued\nvisible again')
    await live.settle()
    await vi.waitFor(
      async () => {
        const { rows } = await db.query<{ text: string }>('SELECT text FROM log_cache')
        expect(rows).toEqual([{ text: 'assistant: [REDACTED:sk-example]\nvisible again\n' }])
      },
      { timeout: 5_000 },
    )
  }, 30_000)

  it('streams only opted-in repos and restarts after a rewrite (#886 AC2, AC6)', async () => {
    const defaultRepo = newRepo('https://github.com/foomakers/default.git')
    writeFileSync(
      join(home, '.pair/fleet/repos.json'),
      JSON.stringify([{ path: defaultRepo, repo: 'foomakers/default' }]),
    )
    writeFileSync(join(repo, '.pair/fleet/settings.json'), '{"live":true}')
    const directory = join(home, '.claude/projects/example')
    mkdirSync(directory, { recursive: true })
    const live = await activeTranscript(repo, '59722977-8479-4b66-b95f-102851807409')
    const ordinary = await activeTranscript(defaultRepo, 'e800a051-b82e-4d65-8275-2d2250aaa64a')
    await live.write('first')
    await ordinary.write('default')
    const process_ = cli(['start', '--repo', repo])
    await online(process_)
    const stored = async () => {
      const { rows } = await db.query<{ text: string; repo: string }>(
        'SELECT text, repo FROM log_cache ORDER BY repo',
      )
      return rows
    }
    await vi.waitFor(
      async () => {
        expect(await stored()).toEqual([{ repo: 'foomakers/pair', text: 'assistant: first\n' }])
      },
      { timeout: 5_000 },
    )
    await live.append('more ghp_live_fixture')
    await ordinary.append('ordinary append')
    await vi.waitFor(
      async () => {
        expect(await stored()).toEqual([
          {
            repo: 'foomakers/pair',
            text: 'assistant: first\nassistant: more [REDACTED:github-token]\n',
          },
        ])
      },
      { timeout: 5_000 },
    )
    const chunks = await events('pair.fleet.v1.log.chunk')
    expect(chunks[1]?.data).toMatchObject({ offset: Buffer.byteLength('assistant: first\n') })
    await live.write('compacted')
    await vi.waitFor(
      async () => {
        expect(await stored()).toEqual([{ repo: 'foomakers/pair', text: 'assistant: compacted\n' }])
      },
      { timeout: 5_000 },
    )
    const quick = await activeTranscript(repo, 'cc2d6dc7-aea7-42ca-9ddd-93e9867bdfd0', 'swift-886')
    await quick.write('quick completion')
    await quick.settle()
    await vi.waitFor(
      async () => {
        expect(await stored()).toContainEqual({
          repo: 'foomakers/pair',
          text: 'assistant: quick completion\n',
        })
      },
      { timeout: 5_000 },
    )
  }, 30_000)
})
