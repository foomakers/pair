import { execFile, fork } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { fileSystemService as disk } from '@pair/content-ops'
import { factoryLineKey } from '@pair/workflows'
import { LOCK_DIRECTORY } from '@pair/workflows/cli'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CLI_ENTRY } from '../../test-utils/cli-entry'

const exec = promisify(execFile)
const factory = '.pair/adoption/tech/factories/demo.yaml'
const facts = '.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs'
const minute = 60_000
let project: string

function write(path: string, content: string) {
  const target = join(project, path)
  disk.mkdirSync(dirname(target), { recursive: true })
  disk.writeFileSync(target, content)
}

const records = 'scratch/automation/factory'
const lineKey = (line: string) => factoryLineKey({ file: join(project, factory), line })
const record = (line: string) => join(records, `${lineKey(line)}.json`)

function lineAt(name: string, at: number, limits = '') {
  const date = new Date(at)
  return `  ${name}:\n    workflow: quick\n    on: schedule\n    timezone: UTC\n    cron: '${date.getUTCMinutes()} ${date.getUTCHours()} * * *'\n${limits}`
}

function tick(...options: string[]) {
  return exec(process.execPath, [...CLI_ENTRY, 'factory', 'tick', ...options], {
    cwd: project,
    env: { ...process.env, INIT_CWD: project },
    timeout: 8_000,
  }).then(
    ({ stdout, stderr }) => ({ status: 0, stdout, stderr }),
    error => {
      if (typeof error.code !== 'number') throw error
      return { status: error.code, stdout: error.stdout as string, stderr: error.stderr as string }
    },
  )
}

function launchScheduled(scheduled: number, deadline: number) {
  return fork(
    CLI_ENTRY.at(-1)!,
    [
      'factory',
      '_scheduled',
      'due',
      String(scheduled),
      '--factory',
      factory,
      '--stop-at',
      new Date(deadline).toISOString(),
    ],
    {
      cwd: project,
      execArgv: CLI_ENTRY.slice(0, -1),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  )
}

beforeEach(() => {
  project = disk.realpathSync(disk.mkdtempSync(join(tmpdir(), 'pair-factory-tick-')))
  write('pair.config.json', JSON.stringify({ working_path: 'scratch' }))
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    `version: 1\nname: quick\nsteps:\n  build: { kind: gate, with: { checks: [ci-green] } }\n`,
  )
  write(facts, 'console.log(JSON.stringify({ cards: [] }))\n')
})

afterEach(() => disk.rmSync(project, { recursive: true, force: true }))

describe('factory tick (#928)', () => {
  it('exits quietly with no factory or with manual and unscheduled lines (AC2)', async () => {
    expect(await tick()).toEqual({ status: 0, stdout: '', stderr: '' })
    write(
      factory,
      'lines:\n  hand: { workflow: quick, on: manual }\n  legacy: { workflow: quick, on: schedule }\n',
    )
    expect(await tick()).toEqual({ status: 0, stdout: '', stderr: '' })
    expect(disk.existsSync(join(project, records))).toBe(false)
  })

  it('rejects the whole factory before any line can start (AC7)', async () => {
    write(
      factory,
      'lines:\n' +
        lineAt('healthy', Date.now() - minute) +
        '  bad: { workflow: quick, on: schedule, cron: wrong }\n',
    )
    const result = await tick()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('cron')
    expect(disk.existsSync(join(project, records))).toBe(false)
  })

  it('reports five skip reasons and preserves an unreadable record (AC2, AC6)', async () => {
    const due = Math.floor(Date.now() / minute) * minute - 5 * minute
    write(
      factory,
      'lines:\n' +
        lineAt('missed', due - 120 * minute) +
        lineAt('recorded', due) +
        lineAt('frequent', due, '    limits: { frequency-minutes: 60 }\n') +
        lineAt('running', due) +
        lineAt('locked', due) +
        lineAt('corrupt', due),
    )
    const startedAt = (at: number) => ({
      startedAt: new Date(at).toISOString(),
      trigger: 'manual',
      cardIds: [],
    })
    write(record('recorded'), JSON.stringify({ starts: [startedAt(due)] }))
    write(record('frequent'), JSON.stringify({ starts: [startedAt(due - minute)] }))
    const lock = (name: string) => join('scratch/automation/locks', lineKey(name))
    write(join(lock('running'), 'holder.json'), JSON.stringify({ pid: process.pid }))
    disk.mkdirSync(join(project, lock('locked')), { recursive: true })
    write(record('corrupt'), '{ incomplete')
    const result = await tick()
    expect(result.status).toBe(1)
    for (const [name, reason] of Object.entries({
      missed: 'missed',
      recorded: 'not due',
      frequent: 'too soon',
      running: 'already running',
      locked: 'locked',
    })) {
      expect(result.stdout).toContain(`${name}: skipped (${reason})`)
      expect(JSON.parse(disk.readFileSync(join(project, record(name))))).toMatchObject({
        lastSkip: { reason },
      })
    }
    expect(result.stdout).toContain('corrupt: skipped (unreadable record)')
    expect(disk.readFileSync(join(project, record('corrupt')))).toBe('{ incomplete')
  })

  it('reads the launcher record from a linked worktree (#928 AC2, PR959-01)', async () => {
    const primary = project
    const linked = join(primary, 'linked')
    const git = (...args: string[]) => exec('git', args, { cwd: primary })
    await git('init')
    await git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'Initial',
    )
    await git('worktree', 'add', '--detach', linked)
    project = linked
    try {
      write('pair.config.json', JSON.stringify({ working_path: 'linked-scratch' }))
      write(factory, 'lines:\n' + lineAt('due', Date.now() - 120 * minute))
      await exec(process.execPath, [...CLI_ENTRY, 'factory', 'run', 'due'], {
        cwd: linked,
        env: { ...process.env, INIT_CWD: linked },
      })
      const history = join(primary, record('due'))
      expect(JSON.parse(disk.readFileSync(history)).starts[0]?.trigger).toBe('manual')
      expect((await tick()).stdout.trim()).toBe('due: skipped (not due)')
      expect(JSON.parse(disk.readFileSync(history)).lastSkip?.reason).toBe('not due')
    } finally {
      project = primary
    }
  })

  it.each(['tick', 'launcher'] as const)(
    'skips an expired occurrence at the %s (#928 AC5, PR959-02)',
    async entry => {
      const scheduled = Math.floor(Date.now() / minute) * minute - 2 * minute
      write(factory, 'lines:\n' + lineAt('due', scheduled, '    limits: { duration-minutes: 1 }\n'))
      if (entry === 'tick') {
        expect((await tick()).stdout.trim()).toBe('due: skipped (missed)')
        expect(disk.existsSync(join(project, records, `${lineKey('due')}.log`))).toBe(false)
      } else {
        const child = launchScheduled(scheduled, scheduled + minute)
        const closed = once(child, 'close')
        const [message] = await once(child, 'message')
        await closed
        expect(message).toEqual({ kind: 'skipped', reason: 'missed' })
      }
      expect(JSON.parse(disk.readFileSync(join(project, record('due'))))).toMatchObject({
        starts: [],
        lastSkip: { reason: 'missed' },
      })
    },
  )

  it('cancels tracker planning at the absolute deadline (#928 AC5, PR959-02)', async () => {
    const scheduled = Math.floor(Date.now() / minute) * minute - 2 * minute
    write(factory, 'lines:\n' + lineAt('due', scheduled))
    let connected = false
    let disconnected = false
    const server = createServer((_req, res) => {
      connected = true
      res.once('close', () => (disconnected = true))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener')
    write(facts, `await fetch('http://127.0.0.1:${address.port}');\n`)
    const child = launchScheduled(scheduled, Date.now() + 3_000)
    const closed = once(child, 'close')
    try {
      await expect.poll(() => connected, { timeout: 2_500 }).toBe(true)
      await expect.poll(() => disconnected, { timeout: 4_000 }).toBe(true)
      await closed
      expect(JSON.parse(disk.readFileSync(join(project, record('due')))).starts[0]).toMatchObject({
        result: 'interrupted',
        cardIds: [],
      })
      expect(disk.existsSync(join(project, 'scratch', LOCK_DIRECTORY, lineKey('due')))).toBe(false)
    } finally {
      server.close()
      server.closeAllConnections()
      await closed
    }
  }, 9_000)

  it('starts once, returns before workflow planning finishes, and passes the absolute deadline (AC1, AC3–AC6)', async () => {
    const scheduled = Math.floor(Date.now() / minute) * minute - 2 * minute
    write(
      factory,
      'lines:\n' +
        lineAt('bad', scheduled) +
        lineAt('due', scheduled, '    limits: { duration-minutes: 30 }\n'),
    )
    write(record('bad'), '{ unreadable')
    const server = createServer((_req, res) => {
      release = () => res.end(JSON.stringify({ cards: [] }))
      arrive()
    })
    let arrive!: () => void
    let release: (() => void) | undefined
    const planning = new Promise<void>(resolve => (arrive = resolve))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener')
    write(
      facts,
      `const reply = await fetch('http://127.0.0.1:${address.port}'); console.log(await reply.text());\n`,
    )
    const pending = Promise.all([tick(), tick()])
    try {
      const results = await pending
      const rows = results.flatMap(({ stdout }) => stdout.trim().split('\n'))
      expect(results.map(({ status }) => status)).toEqual([1, 1])
      expect(rows.filter(row => /^due: started\b/.test(row))).toHaveLength(1)
      expect(rows.filter(row => /^due: skipped\b/.test(row))).toHaveLength(1)
      await planning
      const history = JSON.parse(disk.readFileSync(join(project, record('due'))))
      expect(history.starts).toEqual([
        {
          trigger: 'scheduled',
          cardIds: [],
          startedAt: expect.any(String),
          spendId: expect.any(String),
        },
      ])
      expect(disk.readFileSync(join(project, records, `${lineKey('due')}.log`))).toContain(
        `--stop-at ${new Date(scheduled + 30 * minute).toISOString()}`,
      )
    } finally {
      server.close()
      if (release) {
        release()
        await expect
          .poll(
            () => JSON.parse(disk.readFileSync(join(project, record('due')))).starts[0]?.endedAt,
            { timeout: 3_000 },
          )
          .toEqual(expect.any(String))
      }
    }
  }, 10_000)
})
