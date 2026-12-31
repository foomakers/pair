import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileSystemService as disk } from '@pair/content-ops'
import { LOCK_DIRECTORY } from '@pair/workflows/cli'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLI_ENTRY } from '../../test-utils/cli-entry'
import * as hostProcess from '../run/host-process'
import { handleFactoryCommand, parseFactoryCommand } from './index'
import { handleRunCommand } from '../run/handler'
import { parseRunCommand } from '../run/parser'

const facts = '.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs'
const noCards = { status: 0, stdout: '{"cards":[]}', stderr: '' }
const isoTimestamp = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
let project: string

function write(path: string, content: string) {
  const target = join(project, path)
  disk.mkdirSync(dirname(target), { recursive: true })
  disk.writeFileSync(target, content)
}

function lockPaths() {
  const directory = join(project, 'scratch', LOCK_DIRECTORY)
  return disk.existsSync(directory)
    ? disk.readdirSync(directory).map(entry => join(directory, entry.name))
    : []
}

function recordPaths() {
  const directory = join(project, 'scratch', 'automation', 'factory')
  return disk.existsSync(directory)
    ? disk
        .readdirSync(directory)
        .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
        .map(entry => join(directory, entry.name))
    : []
}

function onlyRecordPath() {
  const paths = recordPaths()
  expect(paths, 'Factory start records in scratch/automation/factory').toHaveLength(1)
  return paths[0]!
}

function readStarts(path: string) {
  return (JSON.parse(disk.readFileSync(path)) as { starts: { startedAt: string }[] }).starts
}

function run(line = 'shipping', dryRun = false) {
  return handleFactoryCommand(parseFactoryCommand({ dryRun }, ['run', line]), {
    ...disk,
    currentWorkingDirectory: () => project,
  })
}

function runProcess(signal?: 'SIGKILL' | 'SIGINT') {
  write(
    facts,
    `${signal === undefined ? '' : `process.kill(process.ppid, '${signal}')\n`}` +
      `console.log(${JSON.stringify(noCards.stdout)})\n`,
  )
  return factoryProcess('run', 'shipping')
}

function factoryProcess(...args: string[]) {
  const preload = join(project, 'factory-fault.cjs')
  const result = spawnSync(process.execPath, [...CLI_ENTRY, 'factory', ...args], {
    cwd: project,
    env: {
      ...process.env,
      INIT_CWD: project,
      PATH: [join(project, 'bin'), dirname(process.execPath), process.env['PATH']].join(delimiter),
      ...(disk.existsSync(preload) && {
        NODE_OPTIONS: `${process.env['NODE_OPTIONS'] ?? ''} --require=${JSON.stringify(preload)}`,
      }),
    },
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (result.error !== undefined) throw result.error
  return result
}

function selectCard() {
  write('.claude/skills/build/SKILL.md', '---\nname: build\n---\n')
  write(
    facts,
    `const card = { id: '42', title: 'Card 42', boardState: 'Ready', labels: [], closed: false, assignees: [], body: '' }
const answers = {
  'workflow-card': card,
  'workflow-cards': { cards: [card] },
  'workflow-dependencies': [{ id: '42', prerequisites: [] }],
}
console.log(JSON.stringify(answers[process.argv[2]]))
`,
  )
  write(
    join(dirname(facts), 'worktree.mjs'),
    `console.log(JSON.stringify({ root: process.cwd(), path: process.cwd(), branch: 'feature/42', created: false, reused: true }))\n`,
  )
}

function writeAgent(script: string) {
  const result = '```json\n{"status":"ok","summary":"Built"}\n```'
  write(
    'bin/claude',
    `#!/usr/bin/env node
const fs = require('node:fs')
function succeed() {
  const result = ${JSON.stringify(result)}
  const usage = { input_tokens: 60, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 15 }
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result, usage }))
}
${script}
`,
  )
  disk.chmodSync(join(project, 'bin/claude'), 0o755)
}

beforeEach(() => {
  project = disk.realpathSync(disk.mkdtempSync(join(tmpdir(), 'pair-factory-lock-')))
  write('pair.config.json', JSON.stringify({ working_path: 'scratch' }))
  write(
    '.pair/adoption/tech/factories/demo.yaml',
    `lines:
  shipping: { workflow: delivery, on: schedule }
  triage: { workflow: delivery, on: manual }
`,
  )
  write(
    '.pair/adoption/tech/workflows/delivery.yaml',
    `version: 1
name: delivery
steps:
  build: { kind: gate, with: { checks: [ci-green] } }
`,
  )
  write(facts, '')
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  disk.rmSync(project, { recursive: true, force: true })
})

describe('factory start records (#927 AC6)', () => {
  it('persists the start before tracker planning can kill the launcher', () => {
    const crashed = runProcess('SIGKILL')
    expect(crashed.signal, crashed.stderr).toBe('SIGKILL')
    expect(readStarts(onlyRecordPath())).toEqual([
      { startedAt: isoTimestamp, trigger: 'manual', cardIds: [], spendId: expect.any(String) },
    ])
  })

  it('keeps separate completed histories for manual and scheduled lines started by hand', async () => {
    vi.spyOn(hostProcess, 'runHostProcess').mockResolvedValue(noCards)
    expect(await run('shipping')).toBe(0)
    expect(await run('triage')).toBe(0)
    expect(await run('shipping')).toBe(0)

    const histories = recordPaths().map(readStarts)
    expect(histories.map(starts => starts.length).sort()).toEqual([1, 2])
    for (const start of histories.flat()) {
      expect(start).toMatchObject({
        startedAt: isoTimestamp,
        trigger: 'manual',
        cardIds: [],
        endedAt: isoTimestamp,
        result: 'ok',
      })
    }
  })

  it('records a failed start after tracker planning fails', async () => {
    vi.spyOn(hostProcess, 'runHostProcess').mockResolvedValue({
      status: 1,
      stdout: '',
      stderr: 'tracker unavailable',
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(await run()).toBe(1)
    expect(readStarts(onlyRecordPath())).toMatchObject([
      { cardIds: [], endedAt: isoTimestamp, result: 'failed' },
    ])
  })

  it('records an interrupted start on SIGINT during planning', () => {
    const interrupted = runProcess('SIGINT')
    expect(interrupted.status, interrupted.stderr).toBe(130)
    expect(readStarts(onlyRecordPath())).toMatchObject([
      { cardIds: [], endedAt: isoTimestamp, result: 'interrupted' },
    ])
  })

  it.each([
    { boundary: 'the next step', signal: 'SIGINT', exitCode: 130, exitSignal: null },
    { boundary: 'the next step', signal: 'SIGKILL', exitCode: null, exitSignal: 'SIGKILL' },
    { boundary: 'the ledger commit', signal: 'SIGKILL', exitCode: null, exitSignal: 'SIGKILL' },
  ])(
    'shows completed step spend after $signal at $boundary (#930 AC2, AC3, AC6)',
    ({ boundary, signal, exitCode, exitSignal }) => {
      if (boundary === 'the ledger commit') {
        write(
          'factory-fault.cjs',
          `const fs = require('node:fs/promises')
const rename = fs.rename
fs.rename = async (from, to) => {
  await rename(from, to)
  if (to.endsWith('.jsonl') && to.includes('/scratch/telemetry/')) process.kill(process.pid, 'SIGKILL')
}
`,
        )
      }
      write(
        '.pair/adoption/tech/workflows/delivery.yaml',
        `version: 1
name: delivery
steps:
  build: { kind: generic, skill: build }
  check: { kind: generic, skill: build }
`,
      )
      selectCard()
      writeAgent(`if (fs.existsSync('first-step')) {
  process.kill(process.ppid, '${signal}')
  if ('${signal}' === 'SIGINT') setInterval(() => {}, 60_000)
} else {
  fs.writeFileSync('first-step', '')
  succeed()
}`)

      const interrupted = factoryProcess('run', 'shipping', '--token-budget', '4000')
      expect(interrupted, interrupted.stdout + interrupted.stderr).toMatchObject({
        status: exitCode,
        signal: exitSignal,
      })
      const status = factoryProcess('status', '--json')
      expect(status.status, status.stderr).toBe(0)
      expect(JSON.parse(status.stdout).lines[0].starts).toMatchObject([
        { result: 'interrupted', spend: { durationMs: expect.any(Number), tokens: { value: 75 } } },
      ])
    },
  )

  it('charges a recovered fault to the interrupted start (#930 AC2, AC3, AC6)', () => {
    selectCard()
    write(
      '.pair/adoption/tech/workflows/delivery.yaml',
      `version: 1
name: delivery
steps:
  build: { kind: generic, skill: build, retries: 1 }
`,
    )
    writeAgent(`if (!fs.existsSync('first-attempt')) {
  fs.writeFileSync('first-attempt', '')
  process.exit(1)
}
succeed()`)
    write(
      'factory-fault.cjs',
      `const fs = require('node:fs/promises')
const rename = fs.rename
fs.rename = async (from, to) => {
  await rename(from, to)
  if (!to.endsWith('/state.json')) return
  const state = JSON.parse(await fs.readFile(to, 'utf8'))
  if (state.steps.build?.attempts?.length) process.kill(process.pid, 'SIGKILL')
}
`,
    )

    const interrupted = factoryProcess('run', 'shipping', '--token-budget', '4000')
    expect(interrupted.signal, interrupted.stdout + interrupted.stderr).toBe('SIGKILL')
    disk.rmSync(join(project, 'factory-fault.cjs'))
    const resumed = factoryProcess('run', 'shipping', '--token-budget', '4000')
    expect(resumed.status, resumed.stdout + resumed.stderr).toBe(0)

    const status = factoryProcess('status', '--json', '--starts', '2')
    expect(status.status, status.stderr).toBe(0)
    expect(JSON.parse(status.stdout).lines[0].starts).toMatchObject([
      {
        result: 'ok',
        spend: { durationMs: expect.any(Number), tokens: { value: 75, incomplete: false } },
      },
      {
        result: 'interrupted',
        spend: { durationMs: expect.any(Number), tokens: { value: null, incomplete: true } },
      },
    ])
  })

  it('retains only the latest 20 starts of a line', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.spyOn(hostProcess, 'runHostProcess').mockResolvedValue(noCards)
    const times = Array.from(
      { length: 21 },
      (_, index) => new Date(Date.UTC(2026, 11, 30, 0, index)),
    )
    for (const at of times) {
      vi.setSystemTime(at)
      expect(await run()).toBe(0)
    }

    expect(
      readStarts(onlyRecordPath())
        .map(start => start.startedAt)
        .sort(),
    ).toEqual(times.slice(1).map(time => time.toISOString()))
  })

  it('refuses a corrupt record, names its path and leaves it intact without planning', async () => {
    const tracker = vi.spyOn(hostProcess, 'runHostProcess').mockResolvedValue(noCards)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await run()).toBe(0)
    const path = onlyRecordPath()
    const corrupt = '{"starts":['
    disk.writeFileSync(path, corrupt)
    tracker.mockClear()

    expect(await run()).toBe(1)
    expect(error.mock.calls.flat().join('\n')).toContain(path)
    expect(tracker).not.toHaveBeenCalled()
    expect(disk.readFileSync(path)).toBe(corrupt)
    expect(lockPaths()).toEqual([])
  })

  it('previews the line without recording a start', async () => {
    const tracker = vi.spyOn(hostProcess, 'runHostProcess').mockResolvedValue(noCards)
    expect(await run('shipping', true)).toBe(0)
    expect(tracker).toHaveBeenCalledOnce()
    expect(recordPaths()).toEqual([])
    expect(disk.existsSync(join(project, 'scratch', LOCK_DIRECTORY))).toBe(false)
  })
})

describe('scheduled factory line claims (#928 AC4)', () => {
  it('records one start for simultaneous launcher requests and refuses a later replay', async () => {
    const tracker = vi.spyOn(hostProcess, 'runHostProcess').mockResolvedValue(noCards)
    const scheduledAt = Date.parse('2026-12-30T08:00:00.000Z')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(scheduledAt))
    const run = parseRunCommand({}, ['delivery'])
    const outcomes: unknown[] = []
    const launch = () =>
      handleRunCommand(
        {
          ...run,
          workflowBatch: {
            ...run.workflowBatch!,
            factory: {
              file: join(project, '.pair/adoption/tech/factories/demo.yaml'),
              line: 'shipping',
              selection: {},
              overrides: {},
              scheduled: { at: scheduledAt, report: (outcome: unknown) => outcomes.push(outcome) },
            },
          },
        },
        { ...disk, currentWorkingDirectory: () => project },
      )

    expect(await Promise.all([launch(), launch()])).toEqual([0, 0])
    expect(await launch()).toBe(0)
    expect(tracker).toHaveBeenCalledOnce()
    expect(readStarts(onlyRecordPath())).toMatchObject([{ trigger: 'scheduled', result: 'ok' }])
    expect(outcomes).toHaveLength(3)
    expect(outcomes).toContainEqual({ kind: 'started' })
    expect(outcomes[2]).toEqual({ kind: 'skipped', reason: 'not due' })
  })
})

describe('factory line locks (#927 AC4)', () => {
  it('refuses a live line before tracker planning and allows a different line', async () => {
    let startPlanning!: () => void
    const planning = new Promise<void>(resolve => (startPlanning = resolve))
    let finishPlanning!: () => void
    const held = new Promise<void>(resolve => (finishPlanning = resolve))
    const tracker = vi
      .spyOn(hostProcess, 'runHostProcess')
      .mockImplementationOnce(async () => {
        startPlanning()
        await held
        return noCards
      })
      .mockResolvedValue(noCards)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = run()

    try {
      await Promise.race([
        planning,
        first.then(code => {
          throw new Error(`Shipping returned ${code} before reaching tracker planning`)
        }),
      ])
      expect(await run('triage')).toBe(0)
      expect(tracker).toHaveBeenCalledTimes(2)
      expect(await run()).toBe(1)
      expect(tracker).toHaveBeenCalledTimes(2)
      const [path] = lockPaths()
      expect(path).toBeDefined()
      const { acquiredAt, pid } = JSON.parse(disk.readFileSync(join(path!, 'holder.json')))
      expect(pid).toBe(process.pid)
      expect(acquiredAt).toEqual(expect.any(String))
      const message = error.mock.calls.flat().join('\n')
      expect(message).toContain(String(pid))
      expect(message).toContain(acquiredAt)
      expect(message).toContain(path!)
    } finally {
      finishPlanning()
      expect(await first).toBe(0)
    }
    expect(lockPaths()).toEqual([])
    expect(await run()).toBe(0)
  })

  it('allows a new start after tracker planning fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(hostProcess, 'runHostProcess')
      .mockResolvedValueOnce({ status: 1, stdout: '', stderr: 'tracker unavailable' })
      .mockResolvedValue(noCards)

    expect(await run()).toBe(1)
    expect(error.mock.calls.flat().join('\n')).toContain('tracker unavailable')
    expect(lockPaths()).toEqual([])
    expect(await run()).toBe(0)
  })

  it('reclaims the lock after a launcher dies during planning', () => {
    const crashed = runProcess('SIGKILL')
    expect(crashed.signal, crashed.stderr).toBe('SIGKILL')
    expect(lockPaths()).toHaveLength(1)

    const restarted = runProcess()
    expect(restarted.status, restarted.stderr).toBe(0)
    expect(restarted.stdout).toContain('none selected')
    expect(lockPaths()).toEqual([])
  })

  it('releases the lock on SIGINT during planning', () => {
    const interrupted = runProcess('SIGINT')
    expect(interrupted.status, interrupted.stderr).toBe(130)
    expect(lockPaths()).toEqual([])

    const restarted = runProcess()
    expect(restarted.status, restarted.stderr).toBe(0)
    expect(restarted.stdout).toContain('none selected')
  })
})
