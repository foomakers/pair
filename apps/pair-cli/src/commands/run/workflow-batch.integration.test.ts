import type { RunStateFile } from '@pair/workflows'
import * as worktrees from '@pair/workflows/worktree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleFactoryCommand, parseFactoryCommand } from '../factory'
import * as cardLocks from './card-lock'
import * as executable from './path-probe'
import * as engine from './spawn'
import type { WorkflowHostDependencies } from './workflow-host'
import {
  fenced,
  fs,
  hostProcess,
  installHostHarness,
  lines,
  project,
  run,
  runDir,
  states,
  success,
  write,
} from './workflow-host.harness'

vi.mock('#config/kb-resolver', () => ({
  getKnowledgeHubDatasetPath: () => '/kb/dataset',
}))
vi.mock('./run-lock', () => ({ acquireRunLock: vi.fn() }))
vi.mock('./host-process', () => ({ runHostProcess: vi.fn() }))
vi.mock('./main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('./main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))

installHostHarness()

const WORKFLOW = `version: 1
name: quick
steps:
  prepare: { kind: generic, skill: my-skill }
  check: { kind: generic, skill: my-skill }
`

type StageEvent = { event: string; card?: string; stage?: string; eligibility?: object }

/** Replays the cards against a fake tracker that closes one of them while its first step runs. */
async function replay(ids: string[], closing: string, options: Record<string, unknown> = {}) {
  const closed = new Set<string>()
  const actions: string[] = []
  write('.pair/adoption/tech/workflows/quick.yaml', WORKFLOW)
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    const [, action, , raw] = args
    actions.push(String(action))
    const id = (JSON.parse(raw ?? '{}') as { cards?: string }).cards ?? ''
    return success(
      JSON.stringify({ cards: [{ id, closed: closed.has(id), assignees: ['alice'] }] }),
    )
  })
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: ids.map(id => ({
      id,
      title: `Card ${id}`,
      labels: [],
      status: 'Ready',
      boardState: 'Ready',
      closed: false,
      prerequisites: [],
      body: '',
    })),
  })
  const mySkill = ({ promptText }: { promptText: string }) => {
    if (promptText.includes(`- card: ${closing}`)) closed.add(closing)
    return fenced({ status: 'ok', summary: 'Passed' })
  }
  const exit = await run(
    ['quick'],
    { 'my-skill': mySkill },
    { card: ids.join(','), json: true, ...options },
    { readSelection },
  )
  expect(exit, lines.join('\n')).toBe(0)
  const events = vi
    .mocked(process.stdout.write)
    .mock.calls.map(([chunk]) => String(chunk))
    .join('')
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line) as StageEvent)
  const stage = (card: string, name: string) =>
    events.find(event => event.card === card && event.stage === name)?.eligibility
  const outcomes = (card: string) =>
    (
      JSON.parse(fs.readFileSync(`${runDir(`quick-${card}`)}/state.json`)) as {
        eligibility: { boundaries: { step: string; outcome: string }[] }
      }
    ).eligibility.boundaries.map(({ step, outcome }) => `${step}:${outcome}`)
  return { stage, outcomes, actions }
}

// Outcomes and the worktree path travel through run paths: same replay on each CI platform.
describe.each(['darwin', 'linux'] as const)('platform %s: #917 two-card replay', platform => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...original, value: platform })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', original)
  })

  it.each([
    ['in sequence', {}],
    ['in parallel', { parallel: '2' }],
  ])('AC5, AC6: replays two cards %s, one closed between two steps', async (_name, options) => {
    const { stage, outcomes, actions } = await replay(['627', '628'], '627', options)

    expect(stage('627', 'prepare')).toEqual({ outcome: 'eligible', at: expect.any(String) })
    expect(stage('627', 'check')).toEqual({
      outcome: 'ineligible',
      at: expect.any(String),
      fact: 'closed',
      suggested: 'parked',
      worktree: `${project}/worktrees/627`,
      continues: ['628'],
    })
    expect(outcomes('627')).toEqual(['prepare:eligible', 'check:ineligible'])

    expect(stage('628', 'check')).toEqual({ outcome: 'eligible', at: expect.any(String) })
    expect(outcomes('628')).toEqual(['prepare:eligible', 'check:eligible'])
    for (const card of ['627', '628'])
      expect(states(`quick-${card}`)).toEqual({ prepare: 'ok', check: 'ok' })
    expect(new Set(actions)).toEqual(new Set(['workflow-cards']))
  })
})

describe('#917 runs named next to an ineligible card', () => {
  it.each([
    ['the other card already finished', ['627', '628'], '628'],
    ['the card runs alone', ['627'], '627'],
  ])('AC5: names no other run when %s', async (_name, ids, closing) => {
    const { stage } = await replay(ids, closing)
    expect(stage(closing, 'check')).toMatchObject({ outcome: 'ineligible' })
    expect(stage(closing, 'check')).not.toHaveProperty('continues')
  })
})

describe('#923 AC2, AC6: host command timeout of the merged-card read (F4, F6)', () => {
  const CONFIGURATION = 'version: 1\ndefaults: { engine: claude }\n'

  it.each([
    { source: 'configuration', seconds: 90, readMs: 45_000, outcome: '#627 done' },
    { source: 'configuration', seconds: 5, readMs: 10_000, outcome: '#627 parked' },
    { source: 'tier', seconds: 90, readMs: 45_000, outcome: '#627 done' },
    { source: 'default', seconds: 30, readMs: 45_000, outcome: '#627 parked' },
  ])(
    'a $seconds s limit from the $source against a $readMs ms read gives $outcome',
    async ({ source, seconds, readMs, outcome }) => {
      const limit = source === 'default' ? '' : `host-command-timeout-seconds: ${seconds}\n`
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `${WORKFLOW}select: { filter: { status: [Ready] } }\n`,
      )
      write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
      write(
        '.pair/adoption/tech/configurations/base.yaml',
        `${CONFIGURATION}name: base\n${source === 'tier' ? '' : limit}`,
      )
      write('.pair/adoption/tech/configurations/slow.yaml', `${CONFIGURATION}name: slow\n${limit}`)
      write(
        'pair.config.json',
        JSON.stringify({
          workflows: {
            quick: {
              configuration: 'base',
              ...(source === 'tier' && { tiers: { 'risk:red': 'slow' } }),
            },
          },
        }),
      )
      let closed = false
      hostProcess.mockImplementation(async (_bin, args, _cwd, options) => {
        const [, action, , raw] = args
        if (action === 'linked-pr-merged')
          return (options?.timeout ?? 0) < readMs
            ? { ...success(), status: null, timedOut: true, error: new Error('ETIMEDOUT') }
            : success('true')
        const ids = (JSON.parse(raw ?? '{}') as { cards?: string }).cards?.split(',') ?? []
        if (action === 'workflow-dependencies')
          return success(JSON.stringify(ids.map(id => ({ id, prerequisites: [] }))))
        return success(
          JSON.stringify({
            cards: ids.map(id => ({
              id,
              title: `Card ${id}`,
              body: '',
              labels: ['risk:red'],
              boardState: 'Ready',
              closed: closed && id === '627',
              assignees: [],
            })),
          }),
        )
      })
      const skills = {
        'my-skill': () => fenced({ status: 'needs-decision', summary: 'Asks', reason: 'choice' }),
      }
      await run(['quick'], skills, { card: '627,628' })
      expect(states('quick-627')['prepare'], lines.join('\n')).not.toBe('pending')

      closed = true
      lines.length = 0
      vi.mocked(process.stdout.write).mockClear()
      await run(['quick'], skills, { card: '627,628' })

      const output = vi.mocked(process.stdout.write).mock.calls.map(([chunk]) => String(chunk))
      expect(output.join('')).toContain(outcome)
      const shown = [...lines, ...output].join('\n')
      const timeout = new RegExp(`#627.*${seconds * 1000} ms.*host-command-timeout-seconds`)
      if (seconds * 1000 < readMs) expect(shown).toMatch(timeout)
      else expect(shown).not.toMatch(timeout)
    },
  )
})

describe('factory run (#927 T-2)', () => {
  const factoryFile = '.pair/adoption/tech/factories/demo.yaml'
  const card = (id: string, boardState = 'Ready', labels: string[] = []) => ({
    id,
    title: `Card ${id}`,
    boardState,
    labels,
    body: '',
    assignees: [],
    closed: false,
  })

  function tracker(cards: ReturnType<typeof card>[]) {
    hostProcess.mockImplementation(async (_bin, [, action, id, raw]) => {
      const scope = JSON.parse(raw ?? '{}') as { cards?: string; factoryFacts?: string[] }
      const ids = scope.cards?.split(',')
      const rows = ids === undefined ? cards : cards.filter(card => ids.includes(card.id))
      if (action === 'workflow-card')
        return success(JSON.stringify(cards.find(card => card.id === id)))
      if (action === 'workflow-dependencies')
        return success(JSON.stringify(rows.map(({ id }) => ({ id, prerequisites: [] }))))
      if (action === 'workflow-cards') {
        const includeBoard = scope.factoryFacts?.includes('status') ?? true
        const cards = rows.map(card => (includeBoard ? card : { ...card, boardState: null }))
        return success(JSON.stringify({ cards }))
      }
      throw new Error(`Unexpected tracker action: ${action}`)
    })
  }

  const output = () =>
    [...lines, ...vi.mocked(process.stdout.write).mock.calls.map(([chunk]) => String(chunk))].join(
      '\n',
    )
  const summaryFiles = () =>
    fs
      .readdirSync(runDir(''))
      .map(({ name }) => `${runDir(name)}/summary.json`)
      .filter(path => fs.existsSync(path))
  const readSummary = (path: string) => JSON.parse(fs.readFileSync(path))
  const start = (line = 'shipping', options: Parameters<typeof parseFactoryCommand>[0] = {}) =>
    handleFactoryCommand(parseFactoryCommand(options, ['run', line]), fs)

  beforeEach(() => {
    const stdin = Object.create(process.stdin, { isTTY: { value: false } }) as typeof process.stdin
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin)
    vi.spyOn(executable, 'createExecutableProbe').mockReturnValue(() => true)
    vi.spyOn(cardLocks, 'acquireCardLock').mockImplementation(({ card }) => ({
      kind: 'acquired',
      lock: { path: `/locks/${card}`, release: vi.fn() },
    }))
    vi.spyOn(worktrees, 'sessionWorktree').mockImplementation(async (_scripts, { story }) => {
      const cwd = `${project}/worktrees/${story}`
      fs.cpSync(`${project}/.claude`, `${cwd}/.claude`, { recursive: true })
      fs.cpSync(`${project}/.agents`, `${cwd}/.agents`, { recursive: true })
      return cwd
    })
    vi.spyOn(engine, 'spawnIteration').mockImplementation(async input => {
      input.onEvent?.({
        type: 'result',
        subtype: 'success',
        result: fenced({ status: 'ok', summary: 'Passed' }),
      })
      return { outcome: 'success', detail: 'terminal event: success' }
    })
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `version: 1
name: quick
steps:
  prepare: { kind: generic, skill: my-skill }
`,
    )
  })

  it('charges only the line that ran the shared card (#930 AC2, AC3)', async () => {
    tracker([card('627')])
    write(
      factoryFile,
      `lines:
  shipping: { workflow: quick, on: manual, limits: { token-budget: 4000 } }
  triage: { workflow: quick, on: manual }
`,
    )
    const now = Date.parse('2026-12-29T08:00:00.000Z')
    vi.useFakeTimers({ toFake: ['Date'], now })
    const acquire = vi.mocked(cardLocks.acquireCardLock).getMockImplementation()!
    const otherCardLock = vi.fn()
    vi.mocked(engine.spawnIteration).mockImplementationOnce(async input => {
      vi.mocked(cardLocks.acquireCardLock).mockImplementation(request => {
        if (request.card !== '627') return acquire(request)
        otherCardLock()
        vi.setSystemTime(now + 1000)
        return { kind: 'held', path: '/locks/627' }
      })
      expect(await start('triage'), output()).toBe(0)
      vi.setSystemTime(now + 2000)
      input.onEvent?.({
        type: 'result',
        subtype: 'success',
        result: fenced({ status: 'ok', summary: 'Passed' }),
        usage: {
          input_tokens: 60,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 15,
        },
      })
      return { outcome: 'success', detail: 'terminal event: success' }
    })

    try {
      expect(await start(), output()).toBe(0)
      expect(otherCardLock).toHaveBeenCalledOnce()
      lines.length = 0
      expect(await handleFactoryCommand(parseFactoryCommand({ json: true }, ['status']), fs)).toBe(
        0,
      )
      const { lines: status } = JSON.parse(lines.join('\n'))
      expect(status).toMatchObject([
        {
          name: 'shipping',
          starts: [{ spend: { durationMs: 2000, tokens: { value: 75, incomplete: false } } }],
        },
        {
          name: 'triage',
          starts: [{ spend: { durationMs: null, tokens: { value: null, incomplete: true } } }],
        },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('finishes both steps after a factory progress rename fails once (#930)', async () => {
    tracker([card('627')])
    write(factoryFile, 'lines:\n  shipping: { workflow: quick, on: manual }\n')
    write('.pair/adoption/tech/workflows/quick.yaml', WORKFLOW)
    const rename = fs.rename.bind(fs)
    let factoryWrites = 0
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to.includes('/automation/factory/') && to.endsWith('.json') && ++factoryWrites === 2) {
        throw Object.assign(new Error('factory record rename failed'), { code: 'EIO' })
      }
      await rename(from, to)
    })

    const exit = await start('shipping', { tokenBudget: '4000' })

    expect(factoryWrites).toBeGreaterThan(2)
    expect(exit, output()).toBe(0)
    expect(states()).toEqual({ prepare: 'ok', check: 'ok' })
  })

  it('charges settlement time to the start that resumes the parked step (#930 AC2, AC6)', async () => {
    tracker([card('627')])
    write(
      factoryFile,
      'lines:\n  shipping: { workflow: quick, on: manual, limits: { token-budget: 4000 } }\n',
    )
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `version: 1
name: quick
steps:
  prepare: { kind: generic, skill: my-skill, gates: [quality-gate] }
`,
    )
    const trackerProcess = hostProcess.getMockImplementation()!
    const now = Date.parse('2026-12-29T08:00:00.000Z')
    hostProcess.mockImplementation(async (...args) => {
      if (!args[1].includes('true')) return trackerProcess(...args)
      vi.setSystemTime(now + 2300)
      return success()
    })
    vi.mocked(engine.spawnIteration).mockImplementationOnce(async input => {
      vi.setSystemTime(now + 1000)
      input.onEvent?.({
        type: 'result',
        subtype: 'success',
        result: fenced({ status: 'ok', summary: 'Passed' }),
        usage: {
          input_tokens: 60,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 15,
        },
      })
      return { outcome: 'success', detail: 'terminal event: success' }
    })

    vi.useFakeTimers({ toFake: ['Date'], now })
    try {
      expect(await start('shipping', { tokenBudget: '75', stopGrace: '0s' }), output()).toBe(0)
      expect(output()).toContain('limit reached: budget')
      vi.setSystemTime(now + 2000)
      expect(await start(), output()).toBe(0)
      expect(states()).toEqual({ prepare: 'ok' })
      expect(engine.spawnIteration).toHaveBeenCalledOnce()

      lines.length = 0
      const status = parseFactoryCommand({ json: true, starts: '2' }, ['status'])
      expect(await handleFactoryCommand(status, fs)).toBe(0)
      const { lines: result } = JSON.parse(lines.join('\n'))
      const [resumed, parked] = result[0].starts
      expect(parked.spend).toEqual({ durationMs: 1000, tokens: { value: 75, incomplete: false } })
      expect(resumed.spend).toEqual({ durationMs: 300, tokens: { value: null, incomplete: true } })
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['2099-01-01T00:45:00Z', 1_800_000],
    ['2099-01-01T00:10:00Z', 600_000],
  ])(
    'AC1, AC6: runs the whole scheduled line without a terminal, stop at %s',
    async (stopAt, windowMs) => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2099-01-01T00:00:00Z'))
      tracker([card('627')])
      write(
        factoryFile,
        `lines:
  shipping:
    workflow: quick
    on: schedule
    limits: { parallel: 2, duration-minutes: 30, token-budget: 4000, frequency-minutes: 60 }
`,
      )
      // Ordinary unscoped runs still require a terminal. A named factory line is authorized scope.
      expect(await run(['quick'], {}, { card: undefined }), output()).toBe(0)
      expect(output()).toContain('Specify --card, --root or --filter to run without a terminal.')
      expect(engine.spawnIteration).not.toHaveBeenCalled()
      lines.length = 0
      vi.mocked(process.stdout.write).mockClear()
      const observedOutput = vi.mocked(engine.spawnIteration).getMockImplementation()!
      vi.mocked(engine.spawnIteration).mockImplementation(async (...args) => {
        for (const line of [
          'Workflow: quick',
          'Parallel: 2 (line)',
          'Max duration: 30m (line)',
          'Token budget: 4000 (line)',
          `Stop at: ${stopAt} (flag)`,
        ]) {
          expect(output()).toContain(line)
        }
        expect(output()).toMatch(/\b627\b/)
        return observedOutput(...args)
      })

      expect(await start('shipping', { stopAt }), output()).toBe(0)
      expect(engine.spawnIteration).toHaveBeenCalledOnce()
      expect(states()).toEqual({ prepare: 'ok' })
      expect(summaryFiles()).toHaveLength(1)
      expect(readSummary(summaryFiles()[0]!).limits).toMatchObject({ windowMs, tokenBudget: 4000 })
    },
  )

  it.each([
    ['with a status predicate', '{ and: [{ status: [Ready] }, { has: [ship] }] }'],
    ['without a status predicate', '{ has: [ship] }'],
  ])(
    'AC1, R957-01: resumes Review before In Progress %s and counts them toward maximum',
    async (_, criteria) => {
      const interrupted = ['610', '609']
      tracker([...interrupted, '608'].map(id => card(id)))
      for (const id of interrupted) {
        await run(['quick'], { 'my-skill': () => undefined }, { card: id })
        expect(states(`quick-${id}`)).toEqual({ prepare: 'failed' })
      }
      await run(
        ['quick'],
        { 'my-skill': () => fenced({ status: 'needs-decision', summary: 'Choose a path' }) },
        { card: '608' },
      )
      expect(states('quick-608')).toEqual({ prepare: 'needs-decision' })
      lines.length = 0
      vi.mocked(process.stdout.write).mockClear()

      tracker([
        card('12', 'Ready', ['ship']),
        card('609', 'In Progress'),
        card('10'),
        card('608', 'Ready', ['ship']),
        card('610', 'Review'),
        card('11', 'Ready', ['ship']),
      ])
      write(
        factoryFile,
        `lines:
  shipping:
    workflow: quick
    on: manual
    criteria: ${criteria}
    order: [number]
    maximum: 3
`,
      )
      expect(await start(), output()).toBe(0)
      expect(
        vi.mocked(engine.spawnIteration).mock.calls.map(([{ cwd }]) => cwd.split('/').at(-1)),
      ).toEqual(['610', '609', '11'])
      expect(states('quick-608')).toEqual({ prepare: 'needs-decision' })
      expect(readSummary(summaryFiles()[0]!).cards).toContainEqual(
        expect.objectContaining({ id: '608', outcome: 'parked' }),
      )
      const directory = `${project}/.pair/working/automation/factory`
      const records = fs.existsSync(directory)
        ? fs.readdirSync(directory).filter(entry => entry.isFile() && entry.name.endsWith('.json'))
        : []
      expect(records, '#927 AC6 writes a start record for the selected batch').toHaveLength(1)
      expect(JSON.parse(fs.readFileSync(`${directory}/${records[0]!.name}`)).starts).toMatchObject([
        { cardIds: ['610', '609', '11'] },
      ])
    },
  )

  it('#918 AC2 918-R8-1: reports and saves retry waits only within the factory maximum', async () => {
    tracker([card('610', 'Review'), card('609', 'In Progress')])
    write(
      'pair.config.json',
      JSON.stringify({ engine: { id: 'claude', backoff: { base: 5, jitter: 0 } } }),
    )
    write(
      factoryFile,
      `lines:
  shipping:
    workflow: quick
    on: manual
    maximum: 1
`,
    )
    const stoppedAt = Date.parse('2099-01-01T00:00:00Z')
    const statSync = fs.statSync.bind(fs)
    vi.spyOn(fs, 'statSync').mockImplementation(path => ({ ...statSync(path), mtimeMs: stoppedAt }))
    vi.useFakeTimers({ now: stoppedAt, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      for (const id of ['610', '609'])
        await run(['quick'], { 'my-skill': () => undefined }, { card: id })
      const step = (id: string) =>
        (JSON.parse(fs.readFileSync(`${runDir(`quick-${id}`)}/state.json`)) as RunStateFile).steps[
          'prepare'
        ]

      const batch = start()
      await vi.advanceTimersByTimeAsync(1)
      const retryAt = '2099-01-01T00:00:05.000Z'
      expect.soft(step('610')?.waitingForRetry).toMatchObject({ attempt: 2, at: retryAt })
      expect.soft(step('609')?.waitingForRetry).toBeUndefined()
      await vi.advanceTimersByTimeAsync(4999)
      expect(await batch, output()).toBe(0)

      expect(step('610')?.state).toBe('ok')
      expect(step('609')?.state).toBe('failed')
      expect(readSummary(summaryFiles()[0]!).cards.map(({ id }: { id: string }) => id)).toEqual([
        '610',
      ])
      expect(output()).toContain(`#610: waiting for a new attempt at ${retryAt}`)
      expect(output()).not.toContain('#609: waiting for a new attempt')
    } finally {
      vi.useRealTimers()
    }
  })

  it('AC3, R957-02: preserves factory flag overrides when the deadline parks a card', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2099-01-01T00:00:00Z'))
    tracker([card('627')])
    write(
      factoryFile,
      `lines:
  shipping:
    workflow: quick
    on: manual
    limits: { parallel: 4, duration-minutes: 30, token-budget: 4000 }
`,
    )

    expect(
      await start('shipping', {
        parallel: '2',
        maxDuration: '10m',
        tokenBudget: '500',
        stopGrace: '30s',
        stopAt: '2098-12-31T23:59:59Z',
      }),
      output(),
    ).toBe(0)
    expect(readSummary(summaryFiles()[0]!).cards).toContainEqual(
      expect.objectContaining({
        id: '627',
        outcome: 'parked',
        reason: expect.stringMatching(/window end/i),
      }),
    )
    const command = lines.find(line => line.trimStart().startsWith('pair-cli factory run '))
    expect(command?.trim()).toBe(
      `pair-cli factory run shipping --factory ${project}/${factoryFile}` +
        ' --parallel 2 --max-duration 10m --token-budget 500 --stop-grace 30s',
    )
    expect(output()).toContain('Add --stop-at with a new future timestamp')
  })

  it('AC1: writes separate summaries by factory file and line while sharing card and workflow runs', async () => {
    tracker([card('627')])
    const definition = `lines:
  shipping: { workflow: quick, on: manual }
  verification: { workflow: quick, on: manual }
`
    write(factoryFile, definition)
    write('other.yaml', definition)
    for (const [line, factory] of [
      ['shipping', 'demo'],
      ['verification', 'demo'],
      ['shipping', './other.yaml'],
    ] as const) {
      expect(await start(line, { factory }), output()).toBe(0)
    }
    expect(summaryFiles()).toHaveLength(3)
    expect(engine.spawnIteration).toHaveBeenCalledOnce()
    expect(states()).toEqual({ prepare: 'ok' })
  })
})
