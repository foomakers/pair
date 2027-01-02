import * as childProcess from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileSystemService as disk } from '@pair/content-ops'
import * as worktrees from '@pair/workflows/worktree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLI_ENTRY } from '../../test-utils/cli-entry'
import * as cardLocks from '../run/card-lock'
import * as executable from '../run/path-probe'
import * as engine from '../run/spawn'
import {
  fenced,
  fs,
  HEAD,
  hostProcess,
  IMPLEMENTED,
  installHostHarness,
  lines,
  project,
  REVIEWED,
  runDir,
  skillOf,
  states,
  success,
  write,
} from '../run/workflow-host.harness'
import { handleFactoryCommand, parseFactoryCommand } from './index'
import { scheduleFactoryLine } from './tick'
import { timerEntry } from './timer'

vi.mock('node:child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
}))

vi.mock('@pair/content-ops', async importOriginal => ({
  ...(await importOriginal<typeof import('@pair/content-ops')>()),
  openAppendFile: async () => ({ fd: 1, close: vi.fn() }),
}))

vi.mock('#config/kb-resolver', () => ({
  getKnowledgeHubDatasetPath: () => '/kb/dataset',
}))
vi.mock('../run/run-lock', () => ({ acquireRunLock: vi.fn() }))
vi.mock('../run/host-process', () => ({ runHostProcess: vi.fn() }))
vi.mock('../run/main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('../run/main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))

const dataset = join(__dirname, '../../../../../packages/knowledge-hub/dataset')

describe('shipped factory presets (#931, #932)', () => {
  installHostHarness()

  const card = (id: string, labels: string[] = [], boardState = 'Ready') => ({
    id,
    title: `Card ${id}`,
    boardState,
    labels,
    body: '',
    assignees: [],
    closed: false,
  })
  const factory = (action: 'validate' | 'run', name: string) =>
    handleFactoryCommand(parseFactoryCommand({}, [action, name]), fs)
  const output = () => lines.join('\n')

  let merged: string[]
  function tracker(cards: ReturnType<typeof card>[]) {
    merged = []
    hostProcess.mockImplementation(async (bin, args) => {
      if (bin === 'sh') return success()
      if (bin === 'git') return success(args[0] === 'status' ? '' : HEAD)
      const [, action, id, raw] = args
      const scope = JSON.parse(raw ?? '{}') as { cards?: string }
      const ids = scope.cards?.split(',')
      const rows = ids === undefined ? cards : cards.filter(one => ids.includes(one.id))
      if (action === 'merge') merged.push(String(id))
      const answers: Record<string, unknown> = {
        'workflow-cards': { cards: rows },
        'workflow-dependencies': rows.map(row => ({ id: row.id, prerequisites: [] })),
        'workflow-card': cards.find(row => row.id === id),
        'workflow-pr-head': { head: HEAD },
        'pr-labels': { labels: ['risk:green'] },
        head: HEAD,
        ci: 'green',
        'base-update': 'current',
        'approval-target': { pr: 12, head: HEAD },
        'approval-answers': [],
        merge: { status: 'ok', summary: 'merged', merged: true, mergeCommit: HEAD },
      }
      return success(JSON.stringify(answers[String(action)] ?? {}))
    })
  }

  let active: Set<string>
  let peak: number
  beforeEach(() => {
    const ship = (path: string) => {
      const target = join('/kb/dataset', path)
      fs.mkdirSync(join(target, '..'), { recursive: true })
      fs.writeFileSync(target, disk.readFileSync(join(dataset, path)))
    }
    for (const name of ['delivery', 'delivery-auto'])
      ship(`.pair/adoption/tech/workflows/${name}.yaml`)
    ship('.pair/adoption/tech/factories/default.yaml')
    write(
      '.pair/adoption/tech/way-of-working.md',
      `### Custom Gate Registry

| Order | Key | Gate | Command | Scope Key | Target | Required | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | adopted | PR gate | \`check-pr\` | quality | pr | Yes | Project gate |
`,
    )
    for (const root of ['.claude', '.agents'])
      write(
        `${root}/skills/pair-capability-align-pr/SKILL.md`,
        '---\nname: pair-capability-align-pr\n---\n',
      )
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')

    vi.spyOn(executable, 'createExecutableProbe').mockReturnValue(() => true)
    vi.spyOn(cardLocks, 'acquireCardLock').mockImplementation(({ card }) => ({
      kind: 'acquired',
      lock: { path: `/locks/${card}`, release: vi.fn() },
    }))
    vi.spyOn(worktrees, 'sessionWorktree').mockImplementation(async (_scripts, { story }) => {
      const cwd = `${project}/worktrees/${story}`
      for (const root of ['.claude', '.agents'])
        fs.cpSync(`${project}/${root}`, `${cwd}/${root}`, { recursive: true })
      return cwd
    })
    active = new Set()
    peak = 0
    vi.spyOn(engine, 'spawnIteration').mockImplementation(async ({ cwd, promptText, onEvent }) => {
      active.add(cwd)
      peak = Math.max(peak, active.size)
      await new Promise(resolve => setImmediate(resolve))
      const answers: Record<string, string> = {
        'pair-process-implement': IMPLEMENTED,
        'pair-process-review': REVIEWED,
        'pair-capability-classify': fenced({
          status: 'ok',
          summary: 'Classified',
          tier: 'risk:green',
          assessed: 'risk:green',
          kept: false,
          labelTarget: 'pr',
        }),
      }
      onEvent?.({ type: 'result', subtype: 'success', result: answers[skillOf(promptText)] ?? '' })
      active.delete(cwd)
      return { outcome: 'success', detail: 'terminal event: success' }
    })
  })

  it('AC1: lists the shipped lines without a project definition', async () => {
    expect(await factory('validate', 'default'), output()).toBe(0)
    const blocks = output().split(/^ {2}(?=[\w-]+:$)/m)
    const block = (name: string) => blocks.find(text => text.startsWith(`${name}:\n`))
    for (const text of [
      'Workflow: delivery\n',
      'Start rule: manual',
      '"criteria":{"status":["Ready"]}',
      'Limits: none',
      'Source: shipped',
    ])
      expect(block('pr')).toContain(text)
    for (const text of [
      'Workflow: delivery-auto\n',
      'Start rule: manual',
      '"criteria":{"and":[{"status":["Ready"]},{"has":["batch"]}]}',
      'Limits: {"parallel":3}',
      'Source: shipped',
    ])
      expect(block('batch')).toContain(text)
    const night = block('night')
    expect(night).toContain('Source: shipped')
    expect(night).toContain('Workflow: delivery-auto\n')
    expect(night).toContain('Start rule: schedule')
    expect(night).toContain('Cron: 0 1 * * * (local)')
    expect(JSON.parse(/Limits: (.*)/.exec(night!)![1]!)).toEqual({
      'duration-minutes': 300,
      'token-budget': 50_000_000,
      parallel: 1,
      'frequency-minutes': 1200,
    })
  })

  it.each([
    ['launch delay', '2027-03-13T01:00:01.200-08:00', '2027-03-14T01:00:00-08:00'],
    ['late recovery and DST', '2027-03-14T01:55:01.200-08:00', '2027-03-15T01:00:00-07:00'],
  ])('#932 F2 AC1: night starts at the next 01:00 after %s', async (_, startedAt, next) => {
    const validate = parseFactoryCommand({ json: true }, ['validate', 'default'])
    expect(await handleFactoryCommand(validate, fs), output()).toBe(0)
    const night = { ...JSON.parse(output()).lines.night, timezone: 'America/Los_Angeles' }
    const scheduledAt = Date.parse(next)
    const decision = scheduleFactoryLine(night, {
      starts: [{ startedAt, trigger: 'scheduled', cardIds: [] }],
      now: scheduledAt + 1000,
      lock: undefined,
    })
    expect(decision).toMatchObject({ kind: 'start', scheduledAt })
  })

  it('#932 AC1: validates a project budget in place of the shipped night budget', async () => {
    const file = '.pair/adoption/tech/factories/default.yaml'
    write(file, fs.readFileSync(join('/kb/dataset', file)).replace('50000000', '1000000'))
    expect(await factory('validate', 'default'), output()).toBe(0)
    const night = output().split(/^ {2}night:\n/m)[1]
    expect(night).toContain('Source: project')
    expect(night).toContain('"token-budget":1000000')
  })

  it('#932 AC3, AC5: explains night opt-in and exclusions without starting work', async () => {
    tracker([
      card('1', ['night']),
      card('2'),
      card('3', ['night', 'risk:red']),
      card('4', ['night'], 'Draft'),
    ])
    const dryRun = parseFactoryCommand({ dryRun: true }, ['run', 'night'])
    expect(await handleFactoryCommand(dryRun, fs), output()).toBe(0)
    expect(output()).toContain('Selected (1):\n  1 Card 1 - matched selection')
    expect(output()).toContain('2 Card 2 - criterion failed: {"has":["night"]}')
    expect(output()).toContain('3 Card 3 - matched exclusion: {"risk":["red"]}')
    expect(output()).toContain('4 Card 4 - criterion failed: {"status":["Ready"]}')
    expect(fs.existsSync(runDir('delivery-auto-1'))).toBe(false)
    expect(engine.spawnIteration).not.toHaveBeenCalled()
  })

  async function nightStatus() {
    lines.length = 0
    const status = parseFactoryCommand({ factory: 'default', json: true }, ['status'])
    expect(await handleFactoryCommand(status, fs), output()).toBe(0)
    const result = JSON.parse(output())
    expect(result.timer.installed).toBe(true)
    return result.lines.find((line: { name: string }) => line.name === 'night')
  }

  async function runScheduled(args: string[]) {
    const send = process.send
    process.send = vi.fn(() => true)
    try {
      const scheduled = parseFactoryCommand(
        { factory: args[5]!, stopAt: args[7]! },
        args.slice(1, 4),
      )
      expect(await handleFactoryCommand(scheduled, fs), output()).toBe(0)
      expect(process.send).toHaveBeenCalledWith({ kind: 'started' }, expect.any(Function))
    } finally {
      if (send) process.send = send
      else delete process.send
    }
  }

  it('#932 F1 AC5: night previews the same batch resume before new work as scheduled execution', async () => {
    tracker([card('41', ['batch'])])
    vi.mocked(engine.spawnIteration).mockImplementationOnce(async ({ onEvent }) => {
      onEvent?.({
        type: 'result',
        subtype: 'success',
        result: IMPLEMENTED,
        usage: { input_tokens: 10, output_tokens: 1 },
      })
      return { outcome: 'success', detail: 'terminal event: success' }
    })
    const batch = parseFactoryCommand({ tokenBudget: '10' }, ['run', 'batch'])
    expect(await handleFactoryCommand(batch, fs), output()).toBe(0)
    expect(merged).toEqual([])
    tracker([card('1', ['night']), card('41', ['batch', 'risk:red'], 'In Progress')])
    lines.length = 0
    const dryRun = parseFactoryCommand({ dryRun: true }, ['run', 'night'])
    expect(await handleFactoryCommand(dryRun, fs), output()).toBe(0)
    expect(engine.spawnIteration).toHaveBeenCalledOnce()
    expect
      .soft(output())
      .toContain(
        'Selected (2):\n  41 Card 41 - resume unfinished delivery-auto run\n  1 Card 1 - matched selection',
      )
    expect.soft(output()).toContain('Excluded (0):')
    const start = new Date(2027, 0, 12, 1)
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    try {
      await runScheduled([
        'factory',
        '_scheduled',
        'night',
        String(start.getTime()),
        '--factory',
        'default',
        '--stop-at',
        new Date(2027, 0, 12, 6).toISOString(),
      ])
      expect(merged).toEqual(['41', '1'])
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['window-end', 'budget-reached'])(
    '#932 AC2–4: night stops at %s and stays idle until tomorrow',
    async stopReason => {
      const start = new Date(2027, 0, 12, 1)
      const end = new Date(2027, 0, 12, 6)
      const entry = timerEntry({ main: project, interval: 5, path: '/bin', cli: 'cli', log: 'log' })
      vi.spyOn(childProcess, 'spawnSync').mockReturnValue({
        status: 0,
        stdout: Buffer.from(entry),
        stderr: Buffer.alloc(0),
        signal: null,
        pid: 1,
        output: [],
      })
      const fork = vi.spyOn(childProcess, 'fork').mockImplementation(() => {
        const child = new childProcess.ChildProcess()
        queueMicrotask(() => child.emit('message', { kind: 'started' }))
        return child
      })
      tracker([
        card('1'),
        card('2', ['night', 'risk:red']),
        card('3', ['night'], 'Draft'),
        card('4', ['night']),
        card('5', ['night']),
      ])
      vi.mocked(engine.spawnIteration).mockImplementationOnce(async ({ onEvent }) => {
        if (stopReason === 'window-end') vi.setSystemTime(end)
        onEvent?.({
          type: 'result',
          subtype: 'success',
          result: IMPLEMENTED,
          usage: {
            input_tokens: 10,
            output_tokens: 20,
            cache_creation_input_tokens: 30,
            cache_read_input_tokens: stopReason === 'budget-reached' ? 49_999_940 : 0,
          },
        })
        return { outcome: 'success', detail: 'terminal event: success' }
      })
      const tick = parseFactoryCommand({ factory: 'default' }, ['tick'])
      vi.useFakeTimers({ toFake: ['Date'], now: start.getTime() - 60_000 })
      try {
        expect(await nightStatus()).toMatchObject({
          nextDue: start.toISOString(),
          limits: { 'duration-minutes': 300 },
          starts: [],
        })
        vi.setSystemTime(start)
        expect(await handleFactoryCommand(tick, fs), output()).toBe(0)
        const args = fork.mock.calls[0]![1] as string[]
        expect(args).toEqual([
          'factory',
          '_scheduled',
          'night',
          String(start.getTime()),
          '--factory',
          '/kb/dataset/.pair/adoption/tech/factories/default.yaml',
          '--stop-at',
          end.toISOString(),
        ])
        await runScheduled(args)
        expect(engine.spawnIteration).toHaveBeenCalledOnce()
        expect(fs.existsSync(runDir('delivery-auto-4'))).toBe(true)
        expect(fs.existsSync(runDir('delivery-auto-5'))).toBe(false)
        vi.setSystemTime(Date.now() + 300_000)
        expect(await handleFactoryCommand(tick, fs), output()).toBe(0)
        expect(output()).toContain('night: skipped')
        expect(fork).toHaveBeenCalledOnce()
        expect.soft(await nightStatus()).toMatchObject({
          starts: [{ startedAt: start.toISOString(), result: 'ok', cardIds: ['4'], stopReason }],
        })
        lines.length = 0
        const status = parseFactoryCommand({ factory: 'default' }, ['status'])
        expect(await handleFactoryCommand(status, fs), output()).toBe(0)
        const row = lines.find(text => text.startsWith('night '))
        expect(row).toContain(stopReason)
        expect(row).toMatch(/\b4\b/)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('AC6: the documented dark override replaces the shipped lines', async () => {
    const page = disk.readFileSync(
      join(dataset, '../../../apps/website/content/docs/reference/factory-yaml.mdx'),
    )
    const example = /### Example: `dark`[\s\S]*?```yaml[^\n]*\n([\s\S]*?)```/.exec(page)![1]!
    write('.pair/adoption/tech/factories/default.yaml', example)
    expect(await factory('validate', 'default'), output()).toBe(0)
    expect(output().match(/Source: \w+/g)).toEqual(['Source: project', 'Source: project'])
    const dark = output().split(/^ {2}dark:\n/m)[1]
    expect(dark).toContain('Workflow: delivery-auto\n')
    expect(dark).toContain('"criteria":{"status":["Ready"]}')
    expect(output()).not.toContain('batch')
  })

  it('AC2: pr delivers a Ready card and parks for approval before merge', async () => {
    tracker([card('1'), card('2', [], 'Draft')])
    expect(await factory('run', 'pr'), output()).toBe(0)
    expect(states('delivery-1')).toMatchObject({
      implement: 'ok',
      checks: 'ok',
      approve: 'needs-decision',
      merge: 'pending',
    })
    expect(fs.existsSync(runDir('delivery-2'))).toBe(false)
    expect(merged).toEqual([])
  })

  it('AC3: batch merges only labelled cards without approval, three at a time', async () => {
    const labelled = ['1', '2', '3', '4']
    tracker([...labelled.map(id => card(id, ['batch'])), card('5')])
    expect(await factory('run', 'batch'), output()).toBe(0)
    expect([...merged].sort()).toEqual(labelled)
    expect(peak).toBe(3)
    expect(fs.existsSync(runDir('delivery-auto-5'))).toBe(false)
  })
})

describe('shipped presets after an install (#931 AC1, AC5)', () => {
  const { spawnSync } = childProcess
  let root: string
  beforeEach(() => {
    root = disk.realpathSync(disk.mkdtempSync(join(tmpdir(), 'pair-presets-')))
  })
  afterEach(() => disk.rmSync(root, { recursive: true, force: true }))

  const cli = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [...CLI_ENTRY, ...args], {
      cwd: root,
      env: { ...process.env, INIT_CWD: root },
      encoding: 'utf8',
      timeout: 30_000,
    })
    return { status, output: stdout + stderr }
  }

  it('keeps the presets shipped and validates delivery-auto', () => {
    expect(spawnSync('git', ['init', '-q', root]).status).toBe(0)
    const installed = cli('install', '--source', dataset, '--offline')
    expect(installed.status, installed.output).toBe(0)

    const factory = cli('factory', 'validate', 'default')
    expect(factory.status, factory.output).toBe(0)
    expect(factory.output.match(/Source: \w+/g)).toEqual(Array(3).fill('Source: shipped'))
    expect(factory.output).toContain('  night:')
    const workflow = cli('workflow', 'validate', 'delivery-auto')
    expect(workflow.status, workflow.output).toBe(0)
  }, 60_000)
})
