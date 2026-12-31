import {
  next,
  record,
  start,
  type RunStateFile,
  type RunTelemetry,
  type StepTelemetry,
} from '@pair/workflows'
import { PassThrough } from 'node:stream'
import { basename, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import deliveryDefinition from '../../../../../.pair/adoption/tech/workflows/delivery.yaml?raw'
import defaultProviders from '../../../../../packages/knowledge-hub/dataset/.pair/adoption/tech/capability-providers/default.yaml?raw'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'
import { acquireRunLock } from './run-lock'
import { buildEngineArgs, createWatchdog, type SpawnIterationInput } from './spawn'
import type { WorkflowHostDependencies } from './workflow-host'
import { readWorkflowCards } from './workflow-selection'

import {
  deps,
  fenced,
  fs,
  HEAD,
  hostProcess,
  IMPLEMENTED,
  installHostHarness,
  launched,
  lines,
  OK,
  project,
  QUICK,
  REGISTRY,
  release,
  REVIEWED,
  run,
  runDir,
  runLedger,
  skillOf,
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

it('#921 AC1 prints every configured limit before the first step', async () => {
  let atLaunch = ''
  const options = {
    stopAt: '2099-01-01T07:00:00Z',
    maxDuration: '2h',
    tokenBudget: '123456',
    stopGrace: '30s',
  }
  await run(
    ['quick'],
    {
      ...OK,
      'pair-process-implement': () => {
        atLaunch = lines.join('\n')
        return IMPLEMENTED
      },
    },
    options,
  )
  for (const value of Object.values(options)) expect(atLaunch).toContain(value)
})

describe('#921 run limits', () => {
  const now = Date.parse('2027-01-01T00:00:00Z')
  const at = (ms: number) => new Date(now + ms).toISOString()
  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  })
  afterEach(() => vi.useRealTimers())

  it('AC2 AC3 prints window end before starting a card past --stop-at', async () => {
    const prepareWorktree = vi.fn(deps(OK).workflow.prepareWorktree!)
    expect(await run(['quick'], OK, { stopAt: at(-1) }, { prepareWorktree })).toBe(0)
    expect(prepareWorktree).not.toHaveBeenCalled()
    expect(launched).toHaveLength(0)
    expect(lines.join('\n')).toMatch(/window end/i)
  })

  it.each([
    ['stop-at first', { stopAt: at(1000), maxDuration: '2s' }, 1000, []],
    ['max-duration first', { stopAt: at(2000), maxDuration: '1s' }, 1000, []],
    ['finish within grace', { maxDuration: '1s', stopGrace: '2s' }, 2999, []],
    ['interrupt at grace', { maxDuration: '1s', stopGrace: '2s' }, 3001, [3000]],
  ] as const)('AC2 AC3 AC9 parks before review (%s)', async (_, limits, elapsed, interrupted) => {
    const stopped: number[] = []
    const finish = deps(OK).workflow.runIteration!
    const runIteration: WorkflowHostDependencies['runIteration'] = async input => {
      const watchdog = createWatchdog(input, () => stopped.push(Date.now() - now))
      await vi.advanceTimersByTimeAsync(elapsed)
      watchdog.clear()
      if (stopped.length) return { outcome: 'failed', detail: 'engine interrupted' }
      return finish(input)
    }

    expect(await run(['quick'], OK, limits, { runIteration }), lines.join('\n')).toBe(0)
    expect(stopped).toEqual(interrupted)
    expect(states()).toEqual({
      implement: interrupted.length ? 'pending' : 'ok',
      review: 'pending',
    })
    expect(lines.join('\n')).toMatch(/window end/i)
  })

  const selection = (ids: string[]) => ({
    cards: ids.map(id => ({
      id,
      title: id,
      body: '',
      status: 'Draft',
      boardState: 'Draft',
      closed: false,
      labels: ['user story'],
      prerequisites: [],
    })),
  })

  it('AC2 AC3 AC5 includes card selection in the shared time window', async () => {
    const options = { card: '627,628', maxDuration: '1s', verbose: true }
    const readSelection = async () => {
      vi.advanceTimersByTime(1000)
      return selection(['627', '628'])
    }
    expect(await run(['quick'], OK, options, { readSelection })).toBe(0)
    expect(launched).toHaveLength(0)
    expect(lines.join('\n')).toMatch(/#627: parked.*window end/i)
    expect(lines.join('\n')).toMatch(/#628: parked.*window end/i)
  })

  function spendFive(input: SpawnIterationInput) {
    const usage = { input_tokens: 2, cache_read_input_tokens: 2, output_tokens: 1 }
    const results: Record<string, string> = {
      'my-skill': fenced({ status: 'ok', summary: 'refined' }),
      'pair-process-implement': IMPLEMENTED,
      'pair-process-review': REVIEWED,
    }
    const result = results[skillOf(input.promptText)]
    input.onEvent?.({ type: 'result', subtype: 'success', result, usage })
    return { outcome: 'success', detail: 'done' } as const
  }

  const saved = (id = '627'): RunStateFile =>
    JSON.parse(fs.readFileSync(join(runDir(`quick-${id}`), 'state.json')))

  it('AC4 reports the actual elapsed time even when a step finishes past --stop-at', async () => {
    const runIteration: WorkflowHostDependencies['runIteration'] = async input => {
      vi.advanceTimersByTime(2000)
      return spendFive(input)
    }
    expect(await run(['quick'], OK, { stopAt: at(1000) }, { runIteration })).toBe(0)
    expect(lines.join('\n')).toMatch(/\b(?:2s|2000ms)\s*(?:\/|of)\s*(?:1s|1000ms)\b/i)
  })

  it('AC4 AC7 reports mixed usage, unknown cache and elapsed time on completion below limits', async () => {
    let sent = ''
    const finish = deps(OK).workflow.runIteration!
    const runIteration: WorkflowHostDependencies['runIteration'] = async input => {
      vi.advanceTimersByTime(500)
      if (skillOf(input.promptText) === 'pair-process-implement') return spendFive(input)
      sent = input.promptText
      return finish(input)
    }
    const options = { maxDuration: '2s', tokenBudget: '50000' }
    expect(await run(['quick'], OK, options, { runIteration })).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
    // ADR-033 fallback counts each message at one token per four characters, rounded up.
    const spent = 5 + Math.ceil(sent.length / 4) + Math.ceil(REVIEWED.length / 4)
    const summary = lines.join('\n')
    expect(summary).toMatch(new RegExp(`\\b${spent}\\s*(?:/|of)\\s*50000\\b`))
    expect(summary).toMatch(/estimated/i)
    expect(summary).toMatch(/unknown.*cached/i)
    expect(summary).toMatch(/\b(?:1s|1000ms)\s*(?:\/|of)\s*(?:2s|2000ms)\b/i)
  })

  it('AC4 saves elapsed time and actual token overspend in the batch summary', async () => {
    const options = { card: '627,628', maxDuration: '3s', tokenBudget: '4', parallel: '1' }
    const readSelection = async () => {
      vi.advanceTimersByTime(1000)
      return selection(['627', '628'])
    }
    const runIteration = async (input: SpawnIterationInput) => spendFive(input)
    expect(await run(['quick'], OK, options, { readSelection, runIteration })).toBe(0)
    const runs = join(project, '.pair/working/runs')
    const dir = fs.readdirSync(runs).find(entry => entry.name.startsWith('quick-selection-'))
    const summary = JSON.parse(fs.readFileSync(join(runs, dir!.name, 'summary.json')))
    expect(summary).toMatchObject({
      totals: { parked: 2 },
      limits: {
        elapsedMs: 1000,
        windowMs: 3000,
        tokenBudget: 4,
        tokens: { value: 5, source: 'measured' },
      },
    })
  })

  it('AC2 AC3 AC4 AC5 counts both parallel cards and parks the queue at their combined budget', async () => {
    const ids = ['627', '628', '629']
    const calls: string[] = []
    const runIteration: WorkflowHostDependencies['runIteration'] = async input => {
      calls.push(basename(input.cwd))
      return spendFive(input)
    }
    const options = { card: ids.join(','), parallel: '2', tokenBudget: '10', verbose: true }
    const exit = await run(['quick'], OK, options, {
      readSelection: async () => selection(ids),
      runIteration,
    })

    expect(exit, lines.join('\n')).toBe(0)
    expect(calls.sort()).toEqual(['627', '628'])
    for (const id of ['627', '628'])
      expect(states(`quick-${id}`)).toEqual({ implement: 'ok', review: 'pending' })
    expect(fs.existsSync(`${project}/worktrees/629`)).toBe(false)
    for (const id of ids)
      expect(lines.join('\n')).toMatch(new RegExp(`#${id}: parked.*limit reached: budget`, 'i'))
    const totals = lines.filter(line => /\b10\s*(?:\/|of)\s*10\b/i.test(line))
    expect(totals).toHaveLength(1)
    expect(totals[0]).toMatch(/tokens/i)
    expect(totals[0]).not.toMatch(/estimated|unknown/i)
  })

  it('AC6 charges a transient retry only when its card launches, then resumes with a fresh budget', async () => {
    const ids = ['627', '628']
    const failed = () => fenced({ status: 'failed', reason: 'no-result', summary: 'no result' })
    for (const card of ids) {
      await run(['quick'], { ...OK, 'pair-process-implement': failed }, { card })
      expect(states(`quick-${card}`)['implement']).toBe('failed')
    }
    const calls: string[] = []
    const over = {
      readSelection: async () => selection(ids),
      runIteration: async (input: SpawnIterationInput) => {
        calls.push(`${basename(input.cwd)}:${skillOf(input.promptText)}`)
        return spendFive(input)
      },
    }
    const options = { card: ids.join(','), parallel: '1', tokenBudget: '5' }
    expect(await run(['quick'], OK, options, over)).toBe(0)
    expect(calls).toEqual(['627:pair-process-implement'])
    expect(saved().autoResumes).toEqual({ implement: 1 })
    expect.soft(saved('628').autoResumes ?? {}).toEqual({})
    expect(await run(['quick'], OK, { ...options, tokenBudget: '15' }, over)).toBe(0)
    expect(calls.slice(1)).toEqual([
      '627:pair-process-review',
      '628:pair-process-implement',
      '628:pair-process-review',
    ])
    for (const id of ids) expect(saved(id).autoResumes).toEqual({ implement: 1 })
  })

  it('#918/#921 AC6 does not charge a retry when the run lock is held', async () => {
    const failed = () => fenced({ status: 'failed', reason: 'no-result', summary: 'no result' })
    await run(['quick'], { ...OK, 'pair-process-implement': failed }, { card: '627' })
    vi.mocked(acquireRunLock).mockReturnValue({ kind: 'run-locked', pid: 42, host: 'worker' })
    await run(
      ['quick'],
      OK,
      { card: '627,628', parallel: '1' },
      {
        readSelection: async () => selection(['627', '628']),
      },
    )
    expect(saved().autoResumes ?? {}).toEqual({})
  })

  it('AC6 AC9 resumes the interrupted agent with its full process retry allowance', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('kind: implement', 'kind: implement\n    retries: 2'),
    )
    const options = { maxDuration: '1s', stopGrace: '1s' }
    const runIteration: WorkflowHostDependencies['runIteration'] = async () => {
      await vi.advanceTimersByTimeAsync(2000)
      return { outcome: 'failed', detail: 'interrupted' }
    }
    expect(await run(['quick'], OK, options, { runIteration })).toBe(0)
    expect(saved().steps['implement']).toMatchObject({ state: 'pending', remainingRetries: 2 })
    expect(await run(['quick'], OK, options)).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
    expect(saved().steps['implement']?.attempts ?? []).toEqual([])
    expect(saved().autoResumes ?? {}).toEqual({})
  })

  it.each([
    ['without gates', QUICK.replace('    gates: [quality-gate]\n', ''), 0],
    ['with gates', QUICK, 1],
  ])('AC6 AC9 keeps a result and its tokens, %s (F-921-02, F-921-06)', async (_, text, gates) => {
    write('.pair/adoption/tech/workflows/quick.yaml', text)
    let gateRuns = 0
    hostProcess.mockImplementation(async bin => {
      if (bin === 'sh') gateRuns++
      return success()
    })
    const calls: string[] = []
    const runIteration: WorkflowHostDependencies['runIteration'] = async input => {
      calls.push(skillOf(input.promptText))
      const finished = spendFive(input)
      // The launcher reports an engine stopped after its last event as timed out.
      return input.limitSignal?.aborted
        ? { outcome: 'failed', cause: 'timed-out', detail: 'run limit reached' }
        : finished
    }
    const options = { tokenBudget: '5', stopGrace: '0s', telemetry: true }
    expect(await run(['quick'], OK, options, { runIteration })).toBe(0)
    expect(await run(['quick'], OK, options, { runIteration })).toBe(0)
    expect(calls).toEqual(['pair-process-implement', 'pair-process-review'])
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
    expect(gateRuns).toBe(gates)
    const tokens = {
      read: { value: 2, source: 'measured' },
      cached: { value: 2, source: 'measured' },
      written: { value: 1, source: 'measured' },
    }
    const rows = fs.readFileSync(runLedger()).trim().split('\n')
    expect(rows.map(row => JSON.parse(row)).filter(row => row.type === 'step')).toMatchObject([
      { step: 'implement', attempt: 1, status: 'ok', tokens },
      { step: 'review', attempt: 1, status: 'ok', tokens },
    ])
  })

  const ledgerOf = () => {
    const rows = fs.readFileSync(runLedger()).trim().split('\n')
    return rows.map(row => JSON.parse(row))
  }

  it.each([
    ['script', true, 'classify, script: ./classify.sh, outputs: { tier: string }'],
    ['script', false, 'classify, script: ./classify.sh, outputs: { tier: string }'],
    ['gate', true, 'gate, gates: [quality-gate]'],
    ['gate', false, 'gate, gates: [quality-gate]'],
  ])(
    'AC6 AC7 AC9 records interrupted %s only after launch (launched=%s, F-921-10)',
    async (kind, started, definition) => {
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `version: 1\nname: quick\nsteps:\n  work: { kind: ${definition} }\n`,
      )
      const aborted: boolean[] = []
      hostProcess.mockImplementation(async (bin, _args, _cwd, settings) => {
        if (kind === 'gate' ? bin !== 'sh' : basename(bin) !== 'classify.sh') return success()
        if (aborted.length === 0) {
          await vi.advanceTimersByTimeAsync(2000)
          aborted.push(settings?.signal?.aborted === true)
          return { ...success(), status: null, ...(started && { launched: true }) }
        }
        aborted.push(settings?.signal?.aborted === true)
        return success('{"tier":"green"}')
      })

      const options = { maxDuration: '1s', stopGrace: '1s', telemetry: true }
      const stepRows = () => ledgerOf().filter(row => row.type === 'step')
      const interrupted = started
        ? [
            {
              step: 'work',
              attempt: 1,
              status: 'blocked',
              reason: 'window-end',
              tokens: { read: { value: null, source: 'unknown' } },
            },
          ]
        : []
      expect(await run(['quick'], OK, options)).toBe(0)
      expect(states()['work']).toBe('pending')
      expect(stepRows()).toMatchObject(interrupted)
      expect(ledgerOf().at(-1)).toMatchObject({ type: 'run', steps: interrupted.length })

      expect(await run(['quick'], OK, options)).toBe(0)
      expect(aborted).toEqual([true, false])
      expect(states()['work']).toBe('ok')
      expect(stepRows()).toMatchObject([...interrupted, { step: 'work', attempt: 2, status: 'ok' }])
      expect(ledgerOf().at(-1)).toMatchObject({ type: 'run', steps: interrupted.length + 1 })
    },
  )

  it('F-921-09 records an interrupted launched step with unknown tokens', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      'version: 1\nname: quick\nsteps:\n  implement: { kind: implement }\n',
    )
    const stopped: WorkflowHostDependencies['runIteration'] = async input => {
      input.onStarted?.()
      await vi.advanceTimersByTimeAsync(2000)
      return { outcome: 'failed', detail: 'interrupted' }
    }
    const options = { maxDuration: '1s', stopGrace: '1s', telemetry: true }
    expect(await run(['quick'], OK, options, { runIteration: stopped })).toBe(0)
    const ledger = ledgerOf()
    expect(ledger.filter(row => row.type === 'step')).toMatchObject([
      {
        step: 'implement',
        status: 'blocked',
        tokens: { read: { value: null, source: 'unknown' } },
      },
    ])
    expect(ledger.at(-1)).toMatchObject({ type: 'run', steps: 1 })
    expect(await run(['quick'], OK, { telemetry: true })).toBe(0)
    expect(ledgerOf().filter(row => row.type === 'step')).toHaveLength(2)
    expect(ledgerOf().at(-1)).toMatchObject({
      type: 'run',
      steps: 2,
      tokens: { read: { unknown: ['implement#1'] } },
    })
  })

  it('F-921-09 omits a step interrupted before the process starts', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      'version: 1\nname: quick\nsteps:\n  implement: { kind: implement }\n',
    )
    const stopped: WorkflowHostDependencies['runIteration'] = async () => {
      await vi.advanceTimersByTimeAsync(2000)
      return { outcome: 'failed', detail: 'interrupted' }
    }
    expect(
      await run(
        ['quick'],
        OK,
        { maxDuration: '1s', stopGrace: '1s', telemetry: true },
        { runIteration: stopped },
      ),
    ).toBe(0)
    expect(ledgerOf().filter(row => row.type === 'step')).toEqual([])
  })

  it.each([
    [
      'a gated review',
      `${QUICK}    gates: [quality-gate]\n`,
      0,
      [{ status: 'ok' }, { status: 'ok', findingCounts: { open: 0 } }],
    ],
    [
      'a gate that fails',
      QUICK.replace('  review:', '    escalate: { failed: stop }\n  review:'),
      1,
      [{ status: 'failed', escalate: { status: 'failed', do: 'stop' } }],
    ],
  ])(
    'AC7 keeps one ledger row per attempt of a parked result, %s (F-921-07)',
    async (_, text, status, settled) => {
      write('.pair/adoption/tech/workflows/quick.yaml', text)
      hostProcess.mockImplementation(async bin =>
        bin === 'sh' ? { ...success(), status } : success(),
      )
      const runIteration = async (input: SpawnIterationInput) => spendFive(input)
      const options = { tokenBudget: '5', stopGrace: '0s', telemetry: true }
      // Each start parks one result and the next one settles it.
      for (let count = 0; count <= settled.length; count++)
        await run(['quick'], OK, options, { runIteration })
      const tokens = { read: { value: 2 }, cached: { value: 2 }, written: { value: 1 } }
      const ledger = ledgerOf()
      expect(ledger.filter(row => row.type === 'step')).toMatchObject(
        settled.map(row => ({ ...row, attempt: 1, tokens })),
      )
      expect(ledger.at(-1)).toMatchObject({
        type: 'run',
        steps: settled.length,
        tokens: { read: { value: 2 * settled.length, source: 'measured' } },
      })
    },
  )

  it.each([
    ['faults with a retry left', { tokenBudget: '5' }, 0, { diagnosis: { kind: 'idle' } }],
    [
      'is interrupted',
      { maxDuration: '1s', stopGrace: '1s' },
      2000,
      { status: 'blocked', reason: 'window-end' },
    ],
  ])(
    'AC7 AC9 records the measured tokens of a step that %s at the limit (F-921-08)',
    async (_, limits, elapsed, parked) => {
      const text = 'version: 1\nname: quick\nsteps:\n  implement: { kind: implement, retries: 1 }\n'
      write('.pair/adoption/tech/workflows/quick.yaml', text)
      const stopped: WorkflowHostDependencies['runIteration'] = async input => {
        const usage = { input_tokens: 2, cache_read_input_tokens: 2, output_tokens: 1 }
        input.onEvent?.({ type: 'result', subtype: 'success', usage })
        await vi.advanceTimersByTimeAsync(elapsed)
        const process = { exitCode: null, signal: null, elapsedMs: 1, stderrTail: [] }
        return {
          outcome: 'failed',
          cause: 'timed-out',
          detail: 'no output',
          process: { ...process, stoppedBy: 'idle' },
        }
      }
      const telemetry = true
      expect(await run(['quick'], OK, { ...limits, telemetry }, { runIteration: stopped })).toBe(0)
      expect(states()).toEqual({ implement: 'pending' })
      const runIteration = async (input: SpawnIterationInput) => spendFive(input)
      expect(await run(['quick'], OK, { telemetry }, { runIteration })).toBe(0)
      const tokens = { read: { value: 2 }, cached: { value: 2 }, written: { value: 1 } }
      const ledger = ledgerOf()
      expect(ledger.filter(row => row.type === 'step')).toMatchObject([
        { ...parked, attempt: 1, tokens },
        { attempt: 2, status: 'ok', tokens },
      ])
      expect(ledger.at(-1)).toMatchObject({
        type: 'run',
        steps: 2,
        tokens: { read: { value: 4, source: 'measured' } },
      })
    },
  )

  it('AC5 AC7 AC9 interrupts a running peer and lists its unmeasured tokens', async () => {
    const ids = ['627', '628']
    const stopped: number[] = []
    let release!: () => void
    const bothRunning = new Promise<void>(resolve => {
      release = resolve
    })
    const runIteration: WorkflowHostDependencies['runIteration'] = async input => {
      if (basename(input.cwd) === '627') {
        await bothRunning
        return spendFive(input)
      }
      const watchdog = createWatchdog(input, () => stopped.push(Date.now() - now))
      release()
      await vi.advanceTimersByTimeAsync(2001)
      watchdog.clear()
      if (stopped.length) return { outcome: 'failed', detail: 'engine interrupted' }
      return spendFive(input)
    }
    const options = { card: ids.join(','), parallel: '2', tokenBudget: '5', stopGrace: '2s' }
    const exit = await run(['quick'], OK, options, {
      readSelection: async () => selection(ids),
      runIteration,
    })

    expect(exit, lines.join('\n')).toBe(0)
    expect(stopped).toEqual([2000])
    expect(states('quick-627')).toEqual({ implement: 'ok', review: 'pending' })
    expect(states('quick-628')).toEqual({ implement: 'pending', review: 'pending' })
    const unknown = lines.filter(line => /unknown/i.test(line) && line.includes('628')).join('\n')
    expect(unknown).toMatch(/implement/)
    for (const component of ['read', 'cached', 'written']) expect(unknown).toContain(component)
  })

  it('AC2 AC3 AC5 stops nested cards at the same budget and leaves the parent resumable', async () => {
    const text = `version: 1
name: quick
steps:
  discover: { kind: brainstorm }
  refine: { kind: generic, skill: my-skill, each: cards }
`
    write('.pair/adoption/tech/workflows/quick.yaml', text)
    write('.claude/skills/pair-process-brainstorm/SKILL.md', '# brainstorm')
    const root = { files: fs, dir: runDir() }
    const cards = ['628', '629']
    await start(root, { text, file: 'quick.yaml' }, { card: '627' })
    await next(root)
    await record(root, 'discover', { status: 'ok', summary: 'discovered', cards })
    const calls: string[] = []
    const runIteration: WorkflowHostDependencies['runIteration'] = async input => {
      calls.push(basename(input.cwd))
      return spendFive(input)
    }
    const exit = await run(
      ['quick'],
      {},
      { tokenBudget: '5' },
      {
        readSelection: async () => selection(cards),
        runIteration,
      },
    )

    expect(exit, lines.join('\n')).toBe(0)
    expect(calls).toEqual(['628'])
    expect(states('quick-628')['refine']).toBe('ok')
    expect(states()['refine']).toBe('pending')
    expect(lines.join('\n')).toMatch(/limit reached: budget/i)
  })
})

it('#940 AC1 reads a root whose card facts take more than 180 seconds', async () => {
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  const ids = Array.from({ length: 35 }, (_, index) => String(index + 2))
  let elapsed = 0
  hostProcess.mockImplementation(async (_bin, [, action, , raw], _cwd, options) => {
    expect(action).toBe('workflow-cards')
    const data = JSON.parse(raw ?? '{}') as { idsOnly?: boolean; cards?: string }
    if (data.idsOnly) return success(JSON.stringify({ ids }))
    const group = data.cards?.split(',') ?? ids
    const duration = group.length * 9_000
    const timeout = options?.timeout ?? 180_000
    elapsed += Math.min(duration, timeout)
    if (duration > timeout)
      return {
        ...success(),
        status: null,
        timedOut: true,
        error: new Error(`host command timed out after ${timeout}ms`),
      }
    return success(
      JSON.stringify({ cards: group.map(id => ({ id, title: `Card ${id}`, body: '' })) }),
    )
  })

  const output = await readWorkflowCards(
    { fs, project: { asset_registries: {} }, cwd: project, main: project },
    { root: '1' },
  )
  expect(output.cards.map(card => card.id)).toEqual(ids)
  expect(elapsed).toBe(315_000)
})

it.each([
  ['workflow-cards', 0],
  ['workflow-cards', 10],
  ['workflow-dependencies', 0],
  ['workflow-dependencies', 10],
])(
  '#940 AC2/AC3 caps a hung %s group at 180 seconds and reports %i cards read',
  async (hungAction, cardsRead) => {
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    const ids = Array.from({ length: 21 }, (_, index) => String(22 - index))
    const reads: { ids: string[]; timeout?: number | undefined }[] = []
    const facts = (action: string | undefined, group: string[]) =>
      action === 'workflow-cards'
        ? { cards: group.map(id => ({ id, title: `Card ${id}`, body: '' })) }
        : group.map(id => ({ id, prerequisites: [] }))
    hostProcess.mockImplementation(async (_bin, [, action, , raw], _cwd, options) => {
      const data = JSON.parse(raw ?? '{}') as { idsOnly?: boolean; cards?: string }
      if (action === 'workflow-cards' && data.idsOnly) return success(JSON.stringify({ ids }))
      const group = data.cards?.split(',') ?? ids
      if (action === hungAction) {
        reads.push({ ids: group, timeout: options?.timeout })
        if (group[0] === ids[cardsRead])
          return {
            ...success(),
            status: null,
            timedOut: true,
            error: new Error(`host command timed out after ${options?.timeout}ms`),
          }
      }
      return success(JSON.stringify(facts(action, group)))
    })

    const read = async () => {
      const output = await readWorkflowCards(
        { fs, project: { asset_registries: {} }, cwd: project, main: project },
        { root: '1' },
      )
      expect(output.cards.map(card => card.id)).toEqual(ids)
      return output.readDependencies?.(ids)
    }

    const error = await read().catch((error: unknown) => error)
    expect(reads).toEqual(
      Array.from({ length: cardsRead / 10 + 1 }, (_, index) => ({
        ids: ids.slice(index * 10, index * 10 + 10),
        timeout: 180_000,
      })),
    )
    expect(error).toMatchObject({
      message: `${hungAction}: ${cardsRead} of 21 cards read: host command timed out after 180000ms`,
    })
  },
)
describe('host command timeout (#923 AC2, AC3, AC6)', () => {
  beforeEach(() => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      'version: 1\nname: quick\nsteps:\n  approval: { kind: approval }\n',
    )
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  })

  it.each([
    ['', 30_000],
    ['host-command-timeout-seconds: 90\n', 90_000],
  ])('applies the host budget with configuration %j', async (setting, timeout) => {
    write(
      '.pair/adoption/tech/configurations/quick.yaml',
      `version: 1\nname: quick\ndefaults: { engine: claude }\n${setting}`,
    )
    hostProcess.mockImplementation(async (_bin, args) => {
      if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
      if (args[1] === 'approval-answers') return success('[]')
      return success('{}')
    })

    expect(await run(['quick'], OK, { config: 'quick' }), lines.join('\n')).toBe(0)
    const target = hostProcess.mock.calls.find(([, args]) => args[1] === 'approval-target')?.[3]
    expect(await run(['quick'], OK, { config: 'quick' }), lines.join('\n')).toBe(0)
    const answers = hostProcess.mock.calls.find(([, args]) => args[1] === 'approval-answers')?.[3]
    expect(target).toMatchObject({ timeout })
    expect(answers).toMatchObject({ timeout: 60_000 })
    expect(answers).not.toMatchObject({ env: { PAIR_HOST_COMMAND_TIMEOUT_MS: '90000' } })
  })

  it('names the expired limit and configuration key', async () => {
    hostProcess.mockImplementation(async (_bin, args) =>
      args[1] === 'approval-target'
        ? { ...success(), status: null, timedOut: true, error: new Error('ETIMEDOUT') }
        : success('{}'),
    )

    expect(await run(['quick']), lines.join('\n')).toBe(1)
    const result = fs.readFileSync(join(runDir(), 'steps/approval/result.json'))
    expect.soft(result).toMatch(/\b(?:30000\s*ms|30\s*s(?:ec(?:onds?)?)?\b)/i)
    expect(result).toContain('host-command-timeout-seconds')
  })
})

describe('command timeout preview and resume (#923 AC5, AC7)', () => {
  const workflowFile = '.pair/adoption/tech/workflows/quick.yaml'
  const configurationFile = '.pair/adoption/tech/configurations/quick.yaml'
  const configuration = 'version: 1\nname: quick\ndefaults: { engine: claude }\n'

  afterEach(() => vi.unstubAllEnvs())

  it.each([
    {
      source: 'declarations',
      env: '70000',
      gateSetting: ', command-timeout-minutes: 2',
      hostSetting: 'host-command-timeout-seconds: 90\n',
      gateValue: /\b(?:120000\s*ms|120\s*s(?:ec(?:onds?)?)?\b|2\s*m(?:in(?:utes?)?)?\b)/i,
      gateSource: /command-timeout-minutes/,
      hostValue: /\b(?:90000\s*ms|90\s*s(?:ec(?:onds?)?)?\b)/i,
      hostSource: /host-command-timeout-seconds/,
    },
    {
      source: 'environment and host default',
      env: '70000',
      gateSetting: '',
      hostSetting: '',
      gateValue: /\b(?:70000\s*ms|70\s*s(?:ec(?:onds?)?)?\b)/i,
      gateSource: /PAIR_GATE_TIMEOUT_MS/,
      hostValue: /\b(?:30000\s*ms|30\s*s(?:ec(?:onds?)?)?\b)/i,
      hostSource: /default/i,
    },
    {
      source: 'built-in defaults',
      env: undefined,
      gateSetting: '',
      hostSetting: '',
      gateValue: /\b(?:600000\s*ms|600\s*s(?:ec(?:onds?)?)?\b|10\s*m(?:in(?:utes?)?)?\b)/i,
      gateSource: /default/i,
      hostValue: /\b(?:30000\s*ms|30\s*s(?:ec(?:onds?)?)?\b)/i,
      hostSource: /default/i,
    },
  ])('shows the timeout values and sources for $source in a dry run', async test => {
    vi.stubEnv('PAIR_GATE_TIMEOUT_MS', test.env)
    write(
      workflowFile,
      `version: 1\nname: quick\nsteps:\n  quality: { kind: gate, with: { gates: [quality-gate]${test.gateSetting} } }\n`,
    )
    if (test.hostSetting) write(configurationFile, configuration + test.hostSetting)

    expect(
      await run(['quick'], OK, { dryRun: true, ...(test.hostSetting && { config: 'quick' }) }),
      lines.join('\n'),
    ).toBe(0)
    const preview = lines.join('\n')
    expect
      .soft(lines.find(line => test.gateValue.test(line)) ?? '', preview)
      .toMatch(test.gateSource)
    expect
      .soft(lines.find(line => test.hostValue.test(line)) ?? '', preview)
      .toMatch(test.hostSource)
    expect(fs.existsSync(runDir())).toBe(false)
  })

  it.each([
    ['environment', '70000', 70_000],
    ['default', undefined, 600_000],
  ])('keeps the original gate fallback from the %s after resume', async (_source, env, timeout) => {
    vi.stubEnv('PAIR_GATE_TIMEOUT_MS', env)
    write(
      workflowFile,
      `version: 1
name: quick
steps:
  prepare: { kind: implement }
  quality: { kind: gate, with: { gates: [quality-gate] } }
`,
    )
    const stop = () => fenced({ status: 'failed', summary: 'retry before running the gate' })
    expect(await run(['quick'], { ...OK, 'pair-process-implement': stop }), lines.join('\n')).toBe(
      1,
    )
    expect(states()).toEqual({ prepare: 'failed', quality: 'pending' })

    vi.stubEnv('PAIR_GATE_TIMEOUT_MS', '91000')
    vi.resetModules()
    const { handleRunCommand: resumeRun } = await import('./handler.js')

    expect(
      await resumeRun(parseRunCommand({ card: '627', cwd: project }, ['quick']), fs, deps(OK)),
      lines.join('\n'),
    ).toBe(0)
    const gate = hostProcess.mock.calls.find(([bin, args]) => bin === 'sh' && args[1] === 'true')
    expect(gate?.[3]).toMatchObject({ timeout })
  })

  it('keeps the authored gate limit on both command paths and the configured host limit after resume', async () => {
    vi.stubEnv('PAIR_GATE_TIMEOUT_MS', '70000')
    const workflow = `version: 1
name: quick
steps:
  prepare: { kind: implement }
  inline:
    kind: gate
    with: { gates: ['command:echo quality'], command-timeout-minutes: 2 }
  registered:
    kind: gate
    gates: [quality-gate]
    with: { command-timeout-minutes: 2 }
  approval: { kind: approval }
`
    write(workflowFile, workflow)
    write(configurationFile, `${configuration}host-command-timeout-seconds: 90\n`)
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    hostProcess.mockImplementation(async (_bin, args) =>
      args[1] === 'approval-target' ? success(JSON.stringify({ pr: 12, head: HEAD })) : success(),
    )
    const stop = () => fenced({ status: 'failed', summary: 'retry before running the gate' })
    expect(
      await run(['quick'], { ...OK, 'pair-process-implement': stop }, { config: 'quick' }),
      lines.join('\n'),
    ).toBe(1)
    expect(states()).toEqual({
      prepare: 'failed',
      inline: 'pending',
      registered: 'pending',
      approval: 'pending',
    })

    write(
      workflowFile,
      workflow.replaceAll('command-timeout-minutes: 2', 'command-timeout-minutes: 3'),
    )
    write(configurationFile, `${configuration}host-command-timeout-seconds: 110\n`)
    vi.stubEnv('PAIR_GATE_TIMEOUT_MS', '91000')

    expect(await run(['quick'], OK, { config: 'quick' }), lines.join('\n')).toBe(0)
    const timeoutOf = (command: string) =>
      hostProcess.mock.calls.find(([, args]) => args[1] === command)?.[3]?.timeout
    expect.soft(timeoutOf('echo quality')).toBe(120_000)
    expect.soft(timeoutOf('true')).toBe(120_000)
    expect(timeoutOf('approval-target')).toBe(90_000)
  })
})

it('reports a missing escalation comment to the console while the run stays parked (#728 AC-8)', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    `${QUICK}    escalate: { needs-decision: { do: stop, comment: 'Decision: {reason}' } }\n`,
  )

  expect(
    await run(['quick'], {
      ...OK,
      'pair-process-review': () =>
        fenced({ status: 'needs-decision', summary: 'waiting', reason: 'pick A or B' }),
    }),
  ).toBe(0)

  expect(states()['review']).toBe('needs-decision')
  expect(lines.join('\n')).toMatch(/comment.*(?:not written|could not be written)/i)
})

const MAPPING = `## State Mapping

| Board State | Macrostate |
| --- | --- |
| Inbox | Draft |
| Planned | Ready |
| Building | In Progress |
| Checking | Review |
| Finished | Done |
`

describe('card state (AC-13)', () => {
  // A fake board that remembers the state it was given; `current` is what the card holds at the start.
  const withBoard = (
    setState: (card: string, state: string) => Promise<void>,
    current: string | null | Error = null,
  ) => {
    let now = current
    return {
      board: {
        getState: async () => {
          if (now instanceof Error) throw now
          return now
        },
        setState: async (card: string, state: string) => {
          await setState(card, state)
          now = state
        },
      },
    }
  }
  beforeEach(() => write('.pair/adoption/tech/way-of-working.md', REGISTRY + MAPPING))

  it('sets Building when implement starts, Checking when review starts, and prints each', async () => {
    const writes: string[] = []
    const board = withBoard(async (card, state) => void writes.push(`${card}:${state}`))
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(writes).toEqual(['627:Building', '627:Checking'])
    expect(lines).toContain('  Card 627: state Building')
  })

  it('a step key overrides the kind: none sets nothing, Done is set when the step ends ok', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('kind: implement\n', 'kind: implement\n    state: none\n').replace(
        'kind: review\n',
        'kind: review\n    state: Done\n',
      ),
    )
    const writes: string[] = []
    const board = withBoard(async (_card, state) => void writes.push(state))
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(writes).toEqual(['Finished'])
  })

  it('never moves back: a card in Checking (Review) stays there through fix', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `${QUICK.replace('kind: review', 'kind: review\n    on-failed: continue')}  fix:\n    kind: fix\n`,
    )
    const fixed = fenced({ status: 'ok', summary: 'fixed', head: HEAD, resolutions: [] })
    const skills = { ...OK, 'pair-process-fix': () => fixed }
    const writes: string[] = []
    const board = withBoard(async (_card, state) => void writes.push(state), 'Checking')
    expect(await run(['quick'], skills, {}, board)).toBe(0)
    expect(launched).toHaveLength(3)

    expect(writes).toEqual([])
  })

  it('moves forward: a card in Building gets Checking when review starts', async () => {
    const writes: string[] = []
    const board = withBoard(async (_card, state) => void writes.push(state), 'Building')
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(writes).toEqual(['Checking'])
  })

  it('a failed read is a warning, sets nothing, and the run goes on', async () => {
    const writes: string[] = []
    const board = withBoard(async (_c, state) => void writes.push(state), new Error('no read'))
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(writes).toEqual([])
    expect(lines.some(line => line.includes('Warning: card state Building not set: no read'))).toBe(
      true,
    )
  })

  it('a failed write is a warning and the run goes on', async () => {
    const board = withBoard(async () => {
      throw new Error('no board')
    })
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(
      lines.some(line => line.includes('Warning: card state Building not set: no board')),
    ).toBe(true)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  describe('#723 T-5 workflow assignment (AC-6, AC-8)', () => {
    const implementOnly = (assign?: string) => `version: 1
name: quick
${assign === undefined ? '' : `assign: ${assign}\n`}steps:
  implement: { kind: implement }
`

    const assignmentHost = (
      actions: string[],
      response = success(JSON.stringify({ status: 'assigned' })),
    ) => {
      write('.claude/skills/pair-capability-workflow/SKILL.md', '# Host bridge fixture')
      write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
      hostProcess.mockImplementation(async (bin, args) => {
        if (bin === 'sh') {
          expect(args).toEqual(['-c', 'true'])
          actions.push('host:gate')
          return success()
        }
        const [, operation, card, raw] = args
        expect(operation).toBe('assign-card')
        expect(card).toBe('627')
        const { assign } = JSON.parse(raw ?? '{}')
        actions.push(`assign:${assign}`)
        return assign === 'none' ? success(JSON.stringify({ status: 'unchanged' })) : response
      })
    }

    it('applies the workflow default and step overrides before board writes and execution', async () => {
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `${implementOnly('me')}  review: { kind: review, assign: alice }
  finish: { kind: gate, gates: [quality-gate], assign: unassign }
`,
      )
      const actions: string[] = []
      assignmentHost(actions)
      const board = withBoard(async (_card, state) => void actions.push(`board:${state}`))
      const skills = {
        'pair-process-implement': () => {
          actions.push('agent:implement')
          return IMPLEMENTED
        },
        'pair-process-review': () => {
          actions.push('agent:review')
          return REVIEWED
        },
      }

      expect(await run(['quick'], skills, {}, board)).toBe(0)

      expect(actions).toEqual([
        'assign:me',
        'board:Building',
        'agent:implement',
        'assign:alice',
        'board:Checking',
        'agent:review',
        'assign:unassign',
        'host:gate',
      ])
      expect(launched[0]?.promptText).toContain('- assignee: none')
      expect(launched[1]?.promptText).not.toContain('- assignee:')
      expect(states()).toEqual({ implement: 'ok', review: 'ok', finish: 'ok' })
    })

    it('#723 F8: claims before applying a start-state override and launching implement', async () => {
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        implementOnly().replace('kind: implement', 'kind: implement, state: Review'),
      )
      const actions: string[] = []
      assignmentHost(actions)
      const board = withBoard(
        async (_card, state) => void actions.push(`board:${state}`),
        'Planned',
      )
      const skills = {
        'pair-process-implement': () => {
          actions.push('agent:implement')
          return IMPLEMENTED
        },
      }

      expect(await run(['quick'], skills, {}, board)).toBe(0)

      expect(actions).toEqual(['assign:me', 'board:Checking', 'agent:implement'])
      expect(launched[0]?.promptText).toContain('- assignee: none')
      expect(launched[0]?.promptText).toContain('- board-state: managed')
    })

    it('suppresses skill assignment for explicit none without asking the host to change ownership', async () => {
      write('.pair/adoption/tech/workflows/quick.yaml', implementOnly('none'))
      const actions: string[] = []
      assignmentHost(actions)

      expect(
        await run(
          ['quick'],
          OK,
          {},
          withBoard(async () => {}),
        ),
      ).toBe(0)

      expect(actions.every(action => action === 'assign:none')).toBe(true)
      expect(launched[0]?.promptText).toContain('- assignee: none')
    })

    it('reuses the frozen workflow assignment when the authored default changes before resume', async () => {
      const path = '.pair/adoption/tech/workflows/quick.yaml'
      write(path, implementOnly('me'))
      const actions: string[] = []
      assignmentHost(actions)
      const board = withBoard(async () => {})
      const failed = () => fenced({ status: 'failed', summary: 'gate red' })
      expect(await run(['quick'], { 'pair-process-implement': failed }, {}, board)).toBe(1)
      actions.length = 0
      write(path, implementOnly('none'))

      expect(await run(['quick'], OK, {}, board)).toBe(0)

      expect(actions).toEqual(['assign:me'])
      expect(states()).toEqual({ implement: 'ok' })
    })

    it.each([
      ['write denied', success(JSON.stringify({ status: 'warning', reason: 'write denied' }))],
      ['read-back unavailable', { ...success(), status: 1, stderr: 'read-back unavailable' }],
    ])(
      'warns on %s and still runs implement with assignment disabled',
      async (reason, response) => {
        write('.pair/adoption/tech/workflows/quick.yaml', implementOnly('me'))
        const actions: string[] = []
        assignmentHost(actions, response)

        expect(
          await run(
            ['quick'],
            OK,
            {},
            withBoard(async () => {}),
          ),
        ).toBe(0)

        expect(actions).toEqual(['assign:me'])
        expect(lines.some(line => line.includes('Warning:') && line.includes(reason))).toBe(true)
        expect(launched[0]?.promptText).toContain('- assignee: none')
        expect(states()).toEqual({ implement: 'ok' })
      },
    )

    it('skips a held card before the first board write or launch and names its owners', async () => {
      write('.pair/adoption/tech/workflows/quick.yaml', implementOnly('me'))
      const actions: string[] = []
      assignmentHost(actions, success(JSON.stringify({ status: 'held', owners: ['alice', 'bob'] })))
      const board = withBoard(async (_card, state) => void actions.push(`board:${state}`))

      expect(await run(['quick'], OK, {}, board)).toBe(0)

      expect(actions).toEqual(['assign:me'])
      expect(launched).toEqual([])
      expect(
        lines.some(line => /skipp/i.test(line) && line.includes('alice') && line.includes('bob')),
      ).toBe(true)
    })

    it.each(['implement', 'rounds/review'])(
      '#723 F6: a held %s resumes at execution one',
      async step => {
        const inLoop = step === 'rounds/review'
        const definition = inLoop
          ? `${implementOnly('none')}  rounds:
    kind: loop
    until: review
    max: 1
    on-max: escalate
    steps:
      review: { kind: review, assign: me }
`
          : implementOnly('me')
        write('.pair/adoption/tech/workflows/quick.yaml', definition)
        const board = withBoard(async () => {})
        const telemetry = () =>
          fs
            .readFileSync(runLedger())
            .trimEnd()
            .split('\n')
            .map(line => JSON.parse(line) as RunTelemetry | StepTelemetry)
        const executions = () =>
          (JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile).steps[step]
            ?.executions ?? 0

        assignmentHost([], success(JSON.stringify({ status: 'held', owners: ['alice'] })))
        expect(await run(['quick'], OK, { telemetry: true }, board)).toBe(0)
        expect.soft(executions()).toBe(0)
        expect(launched).toHaveLength(inLoop ? 1 : 0)
        expect(telemetry().at(-1)).toMatchObject({
          type: 'run',
          status: 'skipped',
          steps: inLoop ? 1 : 0,
        })

        assignmentHost([])
        expect(await run(['quick'], OK, { telemetry: true }, board)).toBe(0)
        expect.soft(executions()).toBe(1)
        expect(launched).toHaveLength(inLoop ? 2 : 1)
        const executionsOfStep = telemetry().flatMap(row =>
          row.type === 'step' && row.step === step ? [row.attempt] : [],
        )
        expect(executionsOfStep).toEqual([1])
        expect(telemetry().at(-1)).toMatchObject({ type: 'run', status: 'done' })
      },
    )
  })
})

it('#701 AC-2 names the approval blocking dependents and how to resume', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    `version: 1
name: quick
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) =>
    success(JSON.stringify(args[1] === 'approval-target' ? { pr: 12, head: HEAD } : {})),
  )
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: ['9', '10', '11'].map(id => ({
      id,
      title: `Card ${id}`,
      body: '',
      labels: [],
      boardState: 'Ready',
      closed: false,
      prerequisites: id === '9' ? [] : ['9'],
    })),
  })
  const result = await run(
    ['quick'],
    {},
    { root: '641', card: undefined, verbose: true },
    { readSelection },
  )
  expect(result, lines.join('\n')).toBe(0)
  expect(lines.some(line => /#9: parked/.test(line))).toBe(true)
  expect(lines.some(line => /#10: waiting/.test(line))).toBe(true)
  expect(lines.some(line => /#11: waiting/.test(line))).toBe(true)
  expect(lines.some(line => /2 cards? waiting for (?:the )?approval of #9/i.test(line))).toBe(true)
  expect(lines.some(line => /resume/i.test(line) && /command/i.test(line))).toBe(true)
})

describe('#723 T-7 held cards in a batch (AC-4)', () => {
  it.each([
    { source: 'explicit assignment', declaresAssign: true, routing: '' },
    { source: 'implicit assignment', declaresAssign: false, routing: '' },
    {
      source: 'implicit assignment with on-failed: continue',
      declaresAssign: false,
      routing: ', on-failed: continue',
    },
  ])(
    'skips for $source, runs independent work, and retries after release',
    async ({ declaresAssign, routing }) => {
      const definition = `version: 1
name: quick
${declaresAssign ? 'assign: me\n' : ''}steps:
  implement: { kind: implement${routing} }
  finish: { kind: generic, skill: my-skill }
`
      write('.pair/adoption/tech/workflows/quick.yaml', definition)
      write('.claude/skills/pair-capability-workflow/SKILL.md', '# Host bridge fixture')
      write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
      write('.pair/adoption/tech/way-of-working.md', REGISTRY + MAPPING)

      let held = true
      const boardWrites: string[] = []
      const assignmentChecks: string[] = []
      hostProcess.mockImplementation(async (_bin, args) => {
        const [, operation, card] = args
        expect(operation).toBe('assign-card')
        assignmentChecks.push(card!)
        return success(
          JSON.stringify(
            card === '627' && held ? { status: 'held', owners: ['alice'] } : { status: 'assigned' },
          ),
        )
      })
      const workflow: Partial<WorkflowHostDependencies> = {
        board: {
          getState: async () => null,
          setState: async id => void boardWrites.push(id),
        },
        readSelection: async () => ({
          cards: ['627', '628', '629'].map(id => ({
            id,
            title: `Story ${id}`,
            body: '',
            labels: [],
            boardState: null,
            closed: false,
            prerequisites: id === '629' ? ['627'] : [],
          })),
        }),
      }
      const skills = {
        'my-skill': () => fenced({ status: 'ok', summary: 'Finished' }),
        'pair-process-implement': () => IMPLEMENTED,
      }
      const batch = () => run(['quick'], skills, { card: '627,628,629', verbose: true }, workflow)
      const launches = () =>
        launched.map(({ cwd, promptText }) => `${basename(cwd)}:${skillOf(promptText)}`)
      const summary = (id: string) => lines.find(line => line.trimStart().startsWith(`#${id}:`))

      expect.soft(await batch()).toBe(0)
      expect.soft(launches()).toEqual(['628:pair-process-implement', '628:my-skill'])
      expect.soft(assignmentChecks).toEqual(declaresAssign ? ['627', '628', '628'] : ['627', '628'])
      expect.soft(summary('627')).toMatch(/#627: skipped.*alice.*card-held/)
      expect.soft(boardWrites).not.toContain('627') // #723 AC-4, F1
      expect.soft(boardWrites).toContain('628')
      expect.soft(summary('628')).toContain('#628: done')
      expect.soft(summary('629')).toContain('#629: waiting — waiting for #627')

      held = false
      launched.length = 0
      lines.length = 0
      expect.soft(await batch()).toBe(0)
      expect
        .soft(launches())
        .toEqual([
          '627:pair-process-implement',
          '627:my-skill',
          '629:pair-process-implement',
          '629:my-skill',
        ])
      expect.soft(summary('628')).toContain('#628: skipped — workflow already complete')
    },
  )
})

describe('always autonomous (AC-12)', () => {
  it.each([[{}], [{ autonomous: true }]])(
    'passes the engine bypass arguments with or without --autonomous (%j)',
    async flags => {
      expect(await run(['quick'], OK, { engine: 'claude', ...flags })).toBe(0)

      expect(launched.map(one => one.autonomyArgs)).toEqual(
        Array(2).fill(['--permission-mode', 'bypassPermissions']),
      )
    },
  )
})

describe('a linear run (AC-1)', () => {
  it('keeps startup and individual step details out of normal output', async () => {
    expect(await run(['quick'])).toBe(0)
    expect(lines.join('\n')).not.toMatch(
      /pair run quick —|1\. implement —|Run dir:|Configuration:|Worktree:|implement: ok —/,
    )
    expect(lines).toContain('  Run: done — every step is ok.')
  })

  it('runs the steps in file order in the card worktree, prints each outcome, leaves every step ok', async () => {
    expect(await run(['quick'], OK, { verbose: true })).toBe(0)

    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
    ])
    expect(launched.map(one => one.cwd)).toEqual(Array(2).fill(join(project, 'worktrees/627')))
    expect(lines).toContain('  implement: ok — PR opened')
    expect(lines).toContain('  review: ok — approved')
    expect(lines).toContain('  Run: done — every step is ok.')
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('stops at the step that fails: exit 1, the reason printed and stored', async () => {
    // #922 AC1: check for exhausted host quota even when the failure came from inside the agent.
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    hostProcess.mockResolvedValue(success('{}'))
    const failing = () => fenced({ status: 'failed', summary: 'gate red', reason: 'quality-gate' })
    expect(await run(['quick'], { ...OK, 'pair-process-implement': failing })).toBe(1)

    expect(hostProcess.mock.calls.filter(([, args]) => args[1] === 'quota')).toHaveLength(1)
    expect(launched).toHaveLength(1)
    expect(lines).not.toContain('  implement: failed — gate red (quality-gate)')
    expect(lines).toContain(
      '  Run: failed at step implement — gate red (quality-gate). Fix it, then resume with: pair-cli run quick --card 627',
    )
    expect(states()).toEqual({ implement: 'failed', review: 'pending' })
    expect(
      JSON.parse(fs.readFileSync(join(runDir(), 'steps/implement/result.json'))),
    ).toMatchObject({ status: 'failed', reason: 'quality-gate' })
  })

  it.each([false, true])(
    'keeps multiline failure details for verbose output (%s)',
    async verbose => {
      const detail = 'test output one\ntest output two'
      const failure = () =>
        fenced({ status: 'failed', summary: 'gate red', reason: 'quality-gate', detail })
      expect(await run(['quick'], { ...OK, 'pair-process-implement': failure }, { verbose })).toBe(
        1,
      )
      expect(lines.join('\n').includes(detail)).toBe(verbose)
      expect(
        JSON.parse(fs.readFileSync(join(runDir(), 'steps/implement/result.json'))),
      ).toMatchObject({ detail })
    },
  )

  it('prints the engine with the level of the cascade that chose it', async () => {
    await run(['quick'], OK, { engine: 'codex', verbose: true })
    expect(lines.find(line => line.startsWith('  Engine: '))).toMatch(
      /^ {2}Engine: codex — .*\(from --engine\)$/,
    )
    expect(launched[0]?.promptText.split('\n')[0]).toBe('Run the pair-process-implement skill.')
  })
})

describe('validation before any launch (AC-2, AC-3)', () => {
  it.each([
    [
      'an unknown kind',
      QUICK.replace('kind: review', 'kind: deploy'),
      "quick.yaml:8: steps.review.kind: unknown kind 'deploy'",
    ],
    [
      'an unknown gate key',
      QUICK.replace('[quality-gate]', '[e2e]'),
      "quick.yaml:6: steps.implement.gates.0: unknown gate key 'e2e' — fix: use one of quality-gate",
    ],
    [
      'a skill that is not installed',
      QUICK.replace('kind: review', 'kind: review\n    skill: nowhere'),
      "quick.yaml:9: steps.review.skill: skill 'nowhere' is not installed",
    ],
  ])('refuses %s, naming file, line and fix, and launches nothing', async (_name, text, error) => {
    write('.pair/adoption/tech/workflows/quick.yaml', text)
    expect(await run(['quick'])).toBe(1)
    expect(lines.some(line => line.includes(error) && line.includes('— fix: '))).toBe(true)
    expect(lines).toContain('  Refused: 1 error(s); nothing was launched.')
    expect(launched).toEqual([])
    expect(fs.existsSync(join(runDir(), 'state.json'))).toBe(false)
  })

  // #674 AC-2, R764-02: the launcher changes directories before invoking any skill.
  it.each(['caller', 'worktree'])(
    'probes the execution directory when the skill exists only in the %s',
    async where => {
      const skill = 'local-notes'
      const dir = 'worktrees/627'
      const prefix = where === 'worktree' ? `${dir}/` : ''
      write(`${prefix}.claude/skills/${skill}/SKILL.md`, 'Notes skill')
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `version: 1\nname: quick\nsteps:\n  notes: { kind: generic, skill: ${skill} }\n`,
      )

      const exit = await run(
        ['quick'],
        {
          [skill]: () => fenced({ status: 'ok', summary: 'Notes' }),
        },
        {},
        {
          prepareWorktree: async () => {
            const path = join(project, dir)
            fs.mkdirSync(path, { recursive: true })
            return path
          },
        },
      )
      if (where === 'caller') {
        expect(exit).toBe(1)
        expect(lines.join('\n')).toContain(`steps.notes.skill: skill '${skill}' is not installed`)
        expect(launched).toEqual([])
        expect(fs.existsSync(join(runDir(), 'state.json'))).toBe(false)
      } else {
        expect(exit, lines.join('\n')).toBe(0)
        expect(launched.map(launch => launch.cwd)).toEqual([join(project, dir)])
      }
    },
  )

  it('--dry-run validates and prints the steps without launching or creating a run', async () => {
    expect(await run(['quick'], OK, { dryRun: true })).toBe(0)
    expect(lines).toContain('  1. implement — implement')
    expect(lines).toContain('  2. review — review')
    expect(lines).toContain('  Dry run: the workflow is valid; nothing was launched.')
    expect(launched).toEqual([])
    expect(fs.existsSync(runDir())).toBe(false)
  })

  it('R754-06: previews and invokes the installed default, keeping explicit names literal', async () => {
    write(
      'pair.config.json',
      JSON.stringify({
        asset_registries: { skills: { prefix: 'team', target_path: 'team/skills' } },
      }),
    )
    const skill = 'team-process-refine-story'
    write(`team/skills/${skill}/SKILL.md`, 'Refine a story.')
    write(`worktrees/627/team/skills/${skill}/SKILL.md`, 'Refine a story.')
    const file = '.pair/adoption/tech/workflows/quick.yaml'
    const definition =
      'version: 1\nname: quick\nsteps:\n  refine: { kind: refine-story, with: { mode: autonomous } }\n'
    write(
      file,
      definition.replace(
        'kind: refine-story',
        'kind: refine-story, skill: pair-process-refine-story',
      ),
    )
    expect(await run(['quick'], {}, { dryRun: true })).toBe(1)
    write(file, definition)
    expect(await run(['quick'], {}, { dryRun: true })).toBe(0)
    expect(lines.some(line => line.includes(`refine: refine-story skill=${skill}`))).toBe(true)
    await run(['quick'], {
      [skill]: () => fenced({ status: 'needs-decision', summary: 'Question' }),
    })
    expect(launched.map(one => skillOf(one.promptText))).toEqual([skill])
  })

  describe('workflow params (#840)', () => {
    const lib = (extra = '') =>
      `version: 1\nname: lib\nparams:\n  skill: { type: string }\n${extra}steps:\n  work: { kind: generic, skill: "\${params.skill}" }\n`
    const root =
      'version: 1\nname: root\nsteps:\n  go: { uses: lib, with: { skill: pair-process-implement } }\n'
    const dir = '.pair/adoption/tech/workflows/'
    const preview = async (name: string, options: Record<string, unknown>) => {
      lines.length = 0
      const exit = await run([name], OK, { dryRun: true, ...options })
      return { exit, out: lines.join('\n') }
    }

    it('an include and the equivalent --param launch expand to the same step', async () => {
      write(dir + 'lib.yaml', lib())
      write(dir + 'root.yaml', root)
      const viaCli = await preview('lib', { param: ['skill=pair-process-implement'] })
      const viaInclude = await preview('root', {})
      expect(viaCli.exit).toBe(0)
      expect(viaInclude.exit).toBe(0)
      expect(viaCli.out).toContain('work: generic skill=pair-process-implement')
      expect(viaInclude.out).toContain('go/work: generic skill=pair-process-implement')
    })

    it('--params-file feeds params and --param wins over it', async () => {
      write(dir + 'lib.yaml', lib())
      write('p.json', '{"skill": "nope-skill"}')
      const viaFile = await preview('lib', {
        paramsFile: 'p.json',
        param: ['skill=pair-process-implement'],
      })
      expect(viaFile.out).toContain('work: generic skill=pair-process-implement')
    })

    it.each([
      ['a missing required param', {}, "missing required param 'skill'"],
      ['an unknown param', { param: ['skill=x', 'other=1'] }, "unknown param 'other'"],
      ['a missing params file', { paramsFile: 'absent.json' }, 'params file not found'],
    ])('refuses %s before launch', async (_name, options, problem) => {
      write(dir + 'lib.yaml', lib())
      const { exit, out } = await preview('lib', options)
      expect(exit).toBe(1)
      expect(out).toContain(problem)
      expect(launched).toEqual([])
    })
  })

  it('--dry-run refuses an invalid workflow', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', QUICK.replace('version: 1', 'version: 2'))
    expect(await run(['quick'], OK, { dryRun: true })).toBe(1)
    expect(
      lines.some(line => line.includes('quick.yaml:1: version: unknown value 2 — fix: use 1')),
    ).toBe(true)
  })
})

describe('#811 T-3 named review providers', () => {
  const providerDirectory = '.pair/adoption/tech/capability-providers'
  const mapName = 'team-review'
  const mapPath = `${providerDirectory}/${mapName}.yaml`
  const file = join(project, mapPath)
  const options = { engine: 'claude' }
  const diff = 'current PR diff at the reviewed head'
  const cost = {
    slot: 'review.assess-cost',
    entryPoint: 'fixture-cost',
    inputs: { diff },
    outputs: {
      verdict: 'cost:green, cost:yellow, cost:orange or cost:red',
      signals: 'list of cost signals and their evidence',
    },
  }
  const security = {
    slot: 'review.assess-security',
    entryPoint: 'fixture-security',
    inputs: { mode: 'review', diff },
    outputs: {
      verdict: 'one line with green, yellow or red verdict and reason',
      findings:
        'list of findings with green/yellow/red severity, introduced/pre-existing origin, category, location and recommendation',
    },
  }
  const definition = `version: 1
name: quick
steps:
  implement: { kind: implement }
  review: { kind: review, with: { provider: ${mapName} } }
  gate: { kind: gate, gates: [quality-gate] }
`

  function writeMap(costEntryPoint = cost.entryPoint) {
    write(
      mapPath,
      `version: 1\nbindings:\n  ${security.slot}: { entryPoint: ${security.entryPoint} }\n  ${cost.slot}: { entryPoint: ${costEntryPoint} }\n`,
    )
  }

  beforeEach(() => {
    const defaults = join('/kb/dataset', providerDirectory, 'default.yaml')
    fs.mkdirSync(join(defaults, '..'), { recursive: true })
    fs.writeFileSync(defaults, defaultProviders)
    write('.pair/adoption/tech/workflows/quick.yaml', definition)
    writeMap()
    for (const provider of [security, cost]) {
      const directory = `.claude/skills/${provider.entryPoint}`
      write(`${directory}/SKILL.md`, `---\nname: ${provider.entryPoint}\n---\n`)
      write(
        `${directory}/capability-provider.json`,
        JSON.stringify({ ...provider, contractVersions: [1], failure: 'stop' }),
      )
    }
  })

  function resolvedProviders(prompt: string) {
    const payload = /^Resolved review providers: (.+)$/m.exec(prompt)?.[1]
    return payload === undefined
      ? { bindings: [] }
      : (JSON.parse(payload) as {
          name: string
          file: string
          bindings: { slot: string; installedEntryPoint: string | null; source: string }[]
        })
  }

  const skills = {
    ...OK,
    'pair-process-review': ({ promptText }: SpawnIterationInput) =>
      fenced({
        status: 'ok',
        summary: 'approved',
        verdict: 'approved',
        reviewedHead: HEAD,
        reportPath: '.pair/working/reviews/12/report.md',
        findings: resolvedProviders(promptText)
          .bindings.filter(binding => binding.source === 'selected map')
          .map(({ installedEntryPoint, slot }) => ({
            id: slot,
            title: `${installedEntryPoint} passed`,
            severity: 'Minor',
            origin: 'new',
            blocking: false,
          })),
      }),
  }

  it('previews the selected map and effective bindings without launching any agent', async () => {
    expect(await run(['quick'], skills, { ...options, dryRun: true }), lines.join('\n')).toBe(0)
    expect(launched).toEqual([])
    expect(fs.existsSync(runDir())).toBe(false)
    const preview = lines.join('\n')
    expect(preview).toContain(`Provider map: ${mapName} — ${file}`)
    for (const { slot, entryPoint } of [security, cost])
      expect(preview).toContain(`${slot}: ${entryPoint} (selected map)`)
    expect(preview).toMatch(/review\.analyze-debt: .*absent.*\(KB default\)/)
  })

  it.each([true, false])(
    'uses the selected bindings on the PR head when the host gate passes=%s',
    async gatePasses => {
      hostProcess.mockImplementation(async bin =>
        bin === 'sh' && !gatePasses ? { ...success(), status: 1 } : success(),
      )

      expect(await run(['quick'], skills, options), lines.join('\n')).toBe(gatePasses ? 0 : 1)

      const review = launched.find(item => skillOf(item.promptText) === 'pair-process-review')
      expect(review?.promptText).toContain('- pr: 12')
      expect(review?.promptText).toContain(`- head: ${HEAD}`)
      expect(states()).toEqual({
        implement: 'ok',
        review: 'ok',
        gate: gatePasses ? 'ok' : 'failed',
      })
      expect(hostProcess).toHaveBeenCalledWith('sh', ['-c', 'true'], review?.cwd, expect.anything())
      const result = JSON.parse(fs.readFileSync(join(runDir(), 'steps/review/result.json')))
      expect(result).toMatchObject({ verdict: 'approved', reviewedHead: HEAD })
      expect(result.findings).toEqual(
        expect.arrayContaining(
          [security, cost].map(({ slot, entryPoint }) =>
            expect.objectContaining({ id: slot, title: `${entryPoint} passed`, blocking: false }),
          ),
        ),
      )
      expect(resolvedProviders(review!.promptText)).toMatchObject({
        name: mapName,
        file,
        bindings: expect.arrayContaining(
          [security, cost].map(({ slot, entryPoint }) => ({
            slot,
            entryPoint,
            installedEntryPoint: entryPoint,
            source: 'selected map',
          })),
        ),
      })
    },
  )

  it.each([true, false])(
    'refuses an unavailable selected binding before launch (dry-run=%s)',
    async dryRun => {
      writeMap('missing-cost')

      expect(await run(['quick'], skills, { ...options, dryRun }), lines.join('\n')).toBe(1)
      expect(launched).toEqual([])
      const diagnostic = lines.join('\n')
      expect(diagnostic).toContain(mapName)
      expect(diagnostic).toContain(cost.slot)
      expect(diagnostic).toContain('missing-cost')
      expect(diagnostic).toMatch(/install or enable it, or correct the binding/i)
    },
  )
})

it.each([
  ['    timeout-minutes: 2\n', 120],
  ['', 7],
])(
  '#704 AC-1: uses the step timeout or falls back to the run cap (%s)',
  async (timeout, seconds) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('    kind: implement\n', `    kind: implement\n${timeout}`),
    )
    const limits: (number | undefined)[] = []
    const recordLimit = (input: SpawnIterationInput) => {
      limits.push(input.timeoutSeconds)
      return IMPLEMENTED
    }
    expect(
      await run(
        ['quick'],
        { ...OK, 'pair-process-implement': recordLimit },
        { iterationTimeout: '7' },
      ),
    ).toBe(0)
    expect(limits).toEqual([seconds])
  },
)

it.each([false, true])('#761: verbose=%s controls the live stderr tail', async verbose => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    QUICK.replace('    kind: implement', '    kind: implement\n    retries: 0'),
  )
  const tty = Object.assign(new PassThrough(), { isTTY: true, columns: 80, rows: 24 })
  let output = ''
  tty.on('data', text => {
    output += String(text)
  })
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(tty as unknown as typeof process.stdout)

  expect(
    await run(
      ['quick'],
      OK,
      { verbose },
      {
        runIteration: async () => ({
          outcome: 'failed',
          detail: 'engine exited',
          process: { exitCode: 1, signal: null, elapsedMs: 42, stderrTail: ['Connection refused'] },
        }),
      },
    ),
  ).toBe(0)
  expect(output.includes('Process fault — implement attempt 1')).toBe(verbose)
  expect(output.includes('  stderr: Connection refused\n')).toBe(verbose)
})

it.each(['complete', 'parked', 'failed'])(
  '#704 F17: headless %s opens recover a terminal fault before returning',
  async disposition => {
    const draft =
      '{ kind: generic, skill: pair-process-implement, retries: 0, escalate: { blocked: continue } }'
    const steps =
      disposition === 'complete'
        ? `  draft: ${draft}`
        : `  rounds:\n    kind: loop\n    max: 1\n    until: draft\n    on-max: ${disposition === 'parked' ? 'escalate' : 'fail'}\n    steps:\n      draft: ${draft}`
    write('.pair/adoption/tech/workflows/quick.yaml', `version: 1\nname: quick\nsteps:\n${steps}\n`)
    const options = { telemetry: true, verbose: true }
    await run(['quick'], { 'pair-process-implement': () => undefined }, options)
    const ledger = runLedger()
    expect(fs.readFileSync(ledger)).toContain('"diagnosis"')
    await fs.unlink(ledger)
    lines.length = 0
    const count = launched.length
    await run(['quick'], { 'pair-process-implement': () => undefined }, options)
    expect(launched).toHaveLength(count)
    expect(lines.join('\n')).toContain(
      `Process fault — ${disposition === 'complete' ? 'draft' : 'rounds/draft round 1'} attempt 1 (crash)`,
    )
    const rows = fs
      .readFileSync(ledger)
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    expect(rows[0]).toMatchObject({
      type: 'step',
      host: 'pair-run',
      attempt: 1,
      diagnosis: { kind: 'crash' },
    })
    expect(rows.at(-1)).toMatchObject({
      type: 'run',
      status: disposition === 'complete' ? 'done' : disposition,
    })
  },
)

it('#704 F17: rechecks a completed run under lock before repairing its final telemetry', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    `version: 1\nname: quick\nsteps:\n  draft: { kind: generic, skill: pair-process-implement, retries: 0, escalate: { blocked: continue } }\n`,
  )
  const options = { telemetry: true }
  const skills = { 'pair-process-implement': () => undefined }
  await run(['quick'], skills, options)
  const ledger = runLedger()
  await fs.unlink(ledger)
  vi.mocked(acquireRunLock).mockImplementationOnce(() => {
    const path = join(runDir(), 'state.json')
    const saved = JSON.parse(fs.readFileSync(path))
    saved.steps.draft.state = 'running'
    fs.writeFileSync(path, JSON.stringify(saved))
    return { kind: 'acquired', release }
  })
  await run(['quick'], skills, options)
  expect(fs.existsSync(ledger)).toBe(false)
})

it('#704 F17: an overlapping restart can archive state before the telemetry lock is acquired', async () => {
  const options = { telemetry: true }
  await run(['quick'], OK, options)
  const ledger = runLedger()
  const state = join(runDir(), 'state.json')
  const exists = fs.existsSync.bind(fs)
  let locked = false
  vi.mocked(acquireRunLock).mockImplementationOnce(() => {
    locked = true
    return { kind: 'acquired', release }
  })
  vi.spyOn(fs, 'existsSync').mockImplementation(path => {
    if (path === ledger && !locked && exists(state)) fs.rmSync(state)
    return exists(path)
  })
  await expect(run(['quick'], OK, options)).resolves.toBe(0)
})

it('#704 F17: a refused backfill preserves the delivery outcome without an incomplete summary and retries on reopen', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    'version: 1\nname: quick\nsteps:\n  draft: { kind: generic, skill: pair-process-implement, retries: 0, escalate: { blocked: continue } }\n',
  )
  const options = { telemetry: true }
  const skills = { 'pair-process-implement': () => undefined }
  await run(['quick'], skills, options)
  const ledger = runLedger()
  await fs.unlink(ledger)
  const rename = fs.rename.bind(fs)
  let failed = false
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (!failed && to === ledger) {
      failed = true
      throw new Error('disk unavailable')
    }
    await rename(from, to)
  })
  expect(await run(['quick'], skills, options)).toBe(0)
  expect(failed).toBe(true)
  expect(fs.existsSync(ledger)).toBe(false)
  expect(lines.join('\n')).toContain('disk unavailable')
  expect(await run(['quick'], skills, options)).toBe(0)
  expect(
    fs
      .readFileSync(ledger)
      .trim()
      .split('\n')
      .map(line => JSON.parse(line)),
  ).toEqual([
    expect.objectContaining({ attempt: 1, diagnosis: expect.objectContaining({ kind: 'crash' }) }),
    expect.objectContaining({ type: 'run', status: 'done', steps: 1 }),
  ])
})

describe('skill and options of a step (AC-4, AC-5)', () => {
  it('runs the skill named by `skill` with the options of `with`, then asks for the result of the kind', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace(
        'kind: review',
        'kind: generic\n    skill: my-skill\n    with:\n      depth: 2',
      ),
    )
    const mine = () => fenced({ status: 'ok', summary: 'noted' })
    expect(await run(['quick'], { ...OK, 'my-skill': mine })).toBe(0)

    const prompt = launched[1]?.promptText ?? ''
    expect(prompt.split('\n').slice(0, 2)).toEqual(['/my-skill', ''])
    expect(prompt).toContain('Options:\n- depth: 2')
    expect(prompt).toContain('Inputs:\n- card: 627\n- branch: feature/US-627-x\n- pr: 12')
    expect(prompt).toContain('End your turn with one JSON object in a fenced `json` block')
  })

  it.each([
    ['a final message with no JSON result', () => 'All done, PR #12 is open.', 'invalid-result'],
    ['an agent that died or timed out', () => undefined, 'no-result'],
  ])('fails the step on %s', async (_name, skill, reason) => {
    expect(await run(['quick'], { ...OK, 'pair-process-implement': skill })).toBe(1)
    expect(
      lines.some(
        line =>
          line.startsWith('  Run: failed at step implement — ') && line.includes(`(${reason}`),
      ),
    ).toBe(true)
    expect(states()).toEqual({ implement: 'failed', review: 'pending' })
  })
})

describe('headless interactive steps (#696 AC-2)', () => {
  it('#703 AC-2: parks brainstorm and prints the session resume instruction', async () => {
    write('.claude/skills/pair-process-brainstorm/SKILL.md', 'Brainstorm.')
    write(
      '.pair/adoption/tech/workflows/discovery.yaml',
      `version: 1
name: discovery
steps:
  discover: { kind: brainstorm }
`,
    )
    expect(await run(['discovery'], {}, { runId: 'discovery-627' })).toBe(0)
    expect(launched).toHaveLength(0)
    expect(states('discovery-627')).toEqual({ discover: 'needs-decision' })
    expect(lines.join('\n')).toMatch(/parked at step discover/)
    expect(lines.join('\n')).toMatch(/resume[^\n]*pair-workflow-run[^\n]*\bdiscovery-627\b/i)
  })

  it.each([
    {
      scenario: 'after an ordinary step',
      before: '  implement: { kind: implement }\n',
      after: '  after: { kind: generic, skill: my-skill }\n',
      available: true,
      expectedLaunches: ['pair-process-implement'],
      expectedStates: { implement: 'ok', decision: 'needs-decision', after: 'pending' },
    },
    {
      scenario: 'without an agent executable',
      before: '',
      after: '',
      available: false,
      expectedLaunches: [],
      expectedStates: { decision: 'needs-decision' },
    },
  ])('parks $scenario and prints how to resume in a session', async test => {
    write(
      '.pair/adoption/tech/workflows/interactive-check.yaml',
      `version: 1
name: interactive-check
steps:
${test.before}  decision: { kind: generic, skill: my-skill, interactive: true }
${test.after}`,
    )
    const runId = 'session-check'
    const skills = { ...OK, 'my-skill': () => fenced({ status: 'ok', summary: 'finished' }) }
    const exit = await run(
      ['interactive-check'],
      skills,
      { runId },
      { engineAvailable: () => test.available },
    )
    const output = lines.join('\n')

    expect(exit, output).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual(test.expectedLaunches)
    expect(states(runId)).toEqual(test.expectedStates)
    expect(output).toMatch(/parked at step decision/)
    expect(output).toMatch(/resume[^\n]*pair-workflow-run[^\n]*\bsession-check\b/i)
  })
})

describe('engine session continuation (#698 AC-4)', () => {
  const priorSession = '7b673a11-e1f9-4614-ac03-37a02193cf1a'
  const handoff = 'The migration keeps the original column through the next release.'
  const first = fenced({
    status: 'ok',
    summary: 'PR opened',
    branch: 'feature/US-627-x',
    pr: 12,
    head: HEAD,
    handoff,
  })
  const state = (): RunStateFile => JSON.parse(fs.readFileSync(join(runDir(), 'state.json')))
  const resumeOf = (input: SpawnIterationInput) => {
    const args = buildEngineArgs(input)
    const index = args.indexOf('--resume')
    return index === -1 ? undefined : args[index + 1]
  }

  beforeEach(() => {
    write('.pair/adoption/tech/workflows/quick.yaml', `${QUICK}    context: resume\n`)
  })

  const resumeFailureTurns = new Map([
    ['lost session', null],
    ['lost session event', 0],
    ['execution error', 1],
  ])

  function failedResume(input: SpawnIterationInput, turns: number | null) {
    const diagnostic = `No conversation found with session ID: ${priorSession}`
    if (turns !== null) {
      input.onEvent?.({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        num_turns: turns,
        session_id: priorSession,
        errors: [diagnostic],
      })
    }
    return {
      outcome: 'failed' as const,
      detail: turns === null ? 'no terminal event' : 'error_during_execution',
      process: { exitCode: 1, signal: null, elapsedMs: 1, stderrTail: [diagnostic] },
    }
  }

  function transport(
    scenario:
      | 'available'
      | 'other engine'
      | 'unreported session'
      | 'lost session'
      | 'lost session event'
      | 'execution error',
  ) {
    return vi.fn<NonNullable<WorkflowHostDependencies['runIteration']>>(async input => {
      const turns = resumeFailureTurns.get(scenario)
      if (skillOf(input.promptText) === 'pair-process-implement') {
        if (scenario !== 'unreported session')
          input.onEvent?.({ type: 'system', subtype: 'init', session_id: priorSession })
        input.onEvent?.({ type: 'result', subtype: 'success', result: first })
      } else if (turns !== undefined && resumeOf(input) === priorSession) {
        return failedResume(input, turns)
      } else if (input.engine.id === 'codex') {
        input.onEvent?.({
          type: 'item.completed',
          item: { type: 'agent_message', text: REVIEWED },
        })
      } else {
        input.onEvent?.({ type: 'result', subtype: 'success', result: REVIEWED })
      }
      return { outcome: 'success', detail: 'terminal event: success' }
    })
  }

  function expectFallback() {
    expect(state().steps['review']).toMatchObject({
      state: 'ok',
      contextFallback: expect.stringMatching(/\S/),
    })
    expect(
      lines.filter(line => !line.includes('use context: handoff or accept the fallback')),
    ).toEqual(
      expect.arrayContaining([expect.stringMatching(/^(?=.*\breview\b)(?=.*\bhandoff\b)/i)]),
    )
  }

  it('uses the preceding Claude session, keeps structured inputs and omits the handoff', async () => {
    const runIteration = transport('available')
    expect(await run(['quick'], OK, { engine: 'claude' }, { runIteration })).toBe(0)

    const inputs = runIteration.mock.calls.map(([input]) => input)
    expect(inputs.map(resumeOf)).toEqual([undefined, priorSession])
    expect(inputs[1]?.promptText).toContain('- pr: 12')
    expect(inputs[1]?.promptText).not.toContain(handoff)
    expect(state().steps['implement']).toMatchObject({ engine: 'claude', sessionId: priorSession })
    expect(state().steps['review']).not.toHaveProperty('contextFallback')
  })

  it.each(['other engine', 'unreported session', 'lost session', 'lost session event'] as const)(
    'prints and records the handoff fallback for %s',
    async scenario => {
      const options = scenario === 'other engine' ? { config: 'quick' } : { engine: 'claude' }
      if (scenario === 'other engine') {
        write(
          '.pair/adoption/tech/configurations/quick.yaml',
          'version: 1\nname: quick\ndefaults: { engine: claude }\nsteps: { review: { engine: codex } }\n',
        )
      }
      const runIteration = transport(scenario)
      expect(await run(['quick'], OK, options, { runIteration })).toBe(0)

      const inputs = runIteration.mock.calls.map(([input]) => input).slice(1)
      const attemptedResume = scenario === 'lost session' || scenario === 'lost session event'
      expect(inputs.map(resumeOf)).toEqual(
        attemptedResume ? [priorSession, undefined] : [undefined],
      )
      if (attemptedResume) expect(inputs[0]?.promptText).not.toContain(handoff)
      expect(inputs.at(-1)?.engine.id).toBe(scenario === 'other engine' ? 'codex' : 'claude')
      expect(inputs.at(-1)?.promptText).toContain(handoff)
      expectFallback()
    },
  )

  it('preserves a resume failure after Claude has started working', async () => {
    const runIteration = transport('execution error')
    expect(await run(['quick'], OK, { engine: 'claude' }, { runIteration })).toBe(1)

    expect(runIteration.mock.calls.map(([input]) => resumeOf(input))).toEqual([
      undefined,
      priorSession,
    ])
    expect(state().steps['review']).toMatchObject({ state: 'failed' })
    expect(state().steps['review']).not.toHaveProperty('contextFallback')
  })

  it('uses the handoff when a resume step interrupted during launch is run again', async () => {
    const runIteration = transport('available')
    await expect(
      run(
        ['quick'],
        OK,
        { engine: 'claude' },
        {
          runIteration: input => {
            if (skillOf(input.promptText) === 'pair-process-review') throw new Error('interrupted')
            return runIteration(input)
          },
        },
      ),
    ).rejects.toThrow('interrupted')
    expect(states()).toEqual({ implement: 'ok', review: 'running' })

    expect(await run(['quick'], OK, { engine: 'claude' }, { runIteration })).toBe(0)
    const inputs = runIteration.mock.calls.map(([input]) => input)
    expect(inputs.map(resumeOf)).toEqual([undefined, undefined])
    expect(inputs[1]?.promptText).toContain(handoff)
    expectFallback()
  })
})

describe('resume (AC-6)', () => {
  it('resumes at a failed step and skips the ok ones', async () => {
    const answers = [fenced({ status: 'failed', summary: 'one blocking finding' }), REVIEWED]
    const skills = { ...OK, 'pair-process-review': () => answers.shift() }
    expect(await run(['quick'], skills)).toBe(1)
    expect(await run(['quick'], skills)).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
      'pair-process-review',
    ])
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('parks on needs-decision: exit 0, what is needed and the command that resumes', async () => {
    const parked = () => fenced({ status: 'needs-decision', summary: 'pick the migration order' })
    expect(await run(['quick'], { ...OK, 'pair-process-review': parked }, { runId: 'mine' })).toBe(
      0,
    )
    expect(lines).toContain(
      '  Run: parked at step review — it needs a person: pick the migration order. Resume with: pair-cli run quick --card 627 --run-id mine',
    )
    expect(states('mine')).toEqual({ implement: 'ok', review: 'needs-decision' })
  })

  it('runs again a step an interrupted launch left running', async () => {
    const crash = () => {
      throw new Error('the process died')
    }
    await expect(run(['quick'], { ...OK, 'pair-process-implement': crash })).rejects.toThrow(
      'the process died',
    )
    expect(states()).toEqual({ implement: 'running', review: 'pending' })

    expect(await run(['quick'])).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('leaves a complete run as it is, and starts it over with --restart', async () => {
    await run(['quick'])
    launched.length = 0
    hostProcess.mockReset().mockResolvedValue(success())
    expect(await run(['quick'])).toBe(0)
    expect(launched).toEqual([])
    expect(lines).toContain(
      '  Run: already complete — nothing to do. Pass --restart to start over.',
    )

    expect(await run(['quick'], OK, { restart: true })).toBe(0)
    expect(launched).toHaveLength(2)
    expect(fs.existsSync(join(runDir(), 'archive'))).toBe(true)
  })
})

const reviewLoop = `version: 1
name: quick
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 1
    on-max: escalate
    steps:
      review: { kind: review }
      fix: { kind: fix }
`

describe('#922 shared host quota', () => {
  const startAt = new Date(2026, 0, 6, 9, 5).getTime()
  const wait = 10 * 60_000
  const resetAt = startAt + wait
  const waitSummary = /\b(?:1 rate limit wait|rate limit waits?:? 1)\b/i
  const quota = (replaySafe = true, reset = resetAt) => ({
    status: 75,
    stdout: JSON.stringify({ kind: 'quota', resetAt: reset, replaySafe }),
    stderr: '',
  })
  const ready = (action: string | undefined) =>
    success(
      action === 'assign-card'
        ? '{"status":"unchanged"}'
        : '{"cards":[{"closed":false,"assignees":[]}]}',
    )
  const quotaOnCi = (reset = resetAt) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK + '  ci:\n    kind: gate\n    with: { checks: [ci-green] }\n',
    )
    hostProcess.mockImplementation(async (_, [, action]) =>
      action !== 'ci'
        ? ready(action)
        : Date.now() < reset
          ? quota(true, reset)
          : success('"green"'),
    )
  }
  const clock = {
    now: () => Date.now(),
    sleep: async (ms: number) => {
      vi.setSystemTime(Date.now() + ms)
    },
  }
  const readSelection = async () => ({
    cards: ['627', '628'].map(id => ({
      id,
      title: id,
      body: '',
      labels: [],
      boardState: 'Ready',
      closed: false,
      prerequisites: [],
    })),
  })
  const batchSummary = (): unknown => {
    const directory = fs
      .readdirSync(runDir(''))
      .find(entry => entry.name.startsWith('quick-selection-'))
    return JSON.parse(fs.readFileSync(join(runDir(directory!.name), 'summary.json')))
  }
  const configureCap = (rateLimitWaitCapMinutes: number) =>
    write('pair.config.json', JSON.stringify({ engine: { id: 'claude', rateLimitWaitCapMinutes } }))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: startAt })
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    hostProcess.mockImplementation(async (_, [, action]) =>
      action === 'quota' && Date.now() < resetAt ? quota() : ready(action),
    )
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('AC2 AC3 AC8 resumes both reviews and counts the shared wait once in the summary', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', QUICK + '    when: { status: [Ready] }\n')
    const reads: string[] = []
    hostProcess.mockImplementation(async (_, [, action, card]) => {
      if (action !== 'workflow-card') return ready(action)
      reads.push(card!)
      if (reads.length === 1) return quota()
      return success('{"labels":[],"boardState":"Ready"}')
    })
    const launch = deps(OK).workflow.runIteration!
    let finishPeer!: () => void
    const peer = new Promise<void>(resolve => {
      finishPeer = resolve
    })
    const batch = run(
      ['quick'],
      OK,
      { card: '627,628', parallel: 2 },
      {
        readSelection,
        runIteration: async input => {
          if (
            basename(input.cwd) === '628' &&
            skillOf(input.promptText) === 'pair-process-implement'
          )
            await peer
          return launch(input)
        },
        clock: { now: clock.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) },
      },
    )
    await vi.advanceTimersByTimeAsync(0)
    finishPeer()
    await vi.advanceTimersByTimeAsync(wait - 1)
    expect.soft(reads).toEqual(['627'])
    expect.soft(lines.join('\n')).toContain('waiting for rate limit reset until 09:15')
    expect
      .soft(launched.map(one => skillOf(one.promptText)))
      .toEqual(['pair-process-implement', 'pair-process-implement'])
    await vi.advanceTimersByTimeAsync(1)
    expect(await batch).toBe(0)
    expect(reads.sort()).toEqual(['627', '627', '628'])
    for (const id of ['627', '628']) expect(states('quick-' + id)['review']).toBe('ok')
    expect(batchSummary()).toMatchObject({ totals: { done: 2 }, rateLimitWaits: 1 })
    expect(lines.filter(line => waitSummary.test(line))).toHaveLength(1)
  })

  it('AC4 preserves the active CI polling budget across a quota wait (Q922-02)', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK + '  ci:\n    kind: gate\n    with: { checks: [ci-green] }\n',
    )
    const reset = startAt + 40 * 60_000
    const reads: number[] = []
    hostProcess.mockImplementation(async (_, [, action]) => {
      if (action !== 'ci') return ready(action)
      reads.push(Date.now())
      return Date.now() < reset ? quota(true, reset) : success('"green"')
    })
    expect(await run(['quick'], OK, {}, { clock })).toBe(0)
    expect(states()['ci']).toBe('ok')
    expect(reads).toEqual([startAt, reset])
  })

  it('parks at the run deadline during a quota wait and resumes the gate later (#922, #921)', async () => {
    quotaOnCi()
    expect(await run(['quick'], OK, { maxDuration: '1m' }, { clock })).toBe(0)
    expect(Date.now()).toBe(startAt + 60_000)
    expect(lines.join('\n')).toMatch(/parked — window end/)

    vi.setSystemTime(resetAt)
    expect(await run(['quick'], OK, {}, { clock })).toBe(0)
    expect(states()['ci']).toBe('ok')
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
    ])
  })

  it('AC2 AC3 waits on an uncertain assignment without repeating the write', async () => {
    hostProcess.mockImplementation(async (_, [, action]) =>
      action === 'assign-card' && Date.now() < resetAt ? quota(false) : ready(action),
    )
    const started: number[] = []
    const implement = () => {
      started.push(Date.now())
      return IMPLEMENTED
    }
    await run(['quick'], { ...OK, 'pair-process-implement': implement }, {}, { clock })
    expect(hostProcess.mock.calls.filter(([, args]) => args[1] === 'assign-card')).toHaveLength(1)
    expect(started).toEqual([resetAt])
  })

  it('AC1 AC3 confirms an interrupted label replacement after reset without replay', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `version: 1
name: quick
steps:
  publish: { kind: labels, with: { replace: { risk: [risk:red] } } }
`,
    )
    const reads: number[] = []
    const writes: unknown[] = []
    hostProcess.mockImplementation(async (_, [, action, , raw]) => {
      if (action === 'label-card') {
        writes.push(JSON.parse(raw!))
        return quota(false)
      }
      if (action !== 'workflow-card') return ready(action)
      reads.push(Date.now())
      return success(
        JSON.stringify({ labels: ['user story', writes.length ? 'risk:red' : 'risk:green'] }),
      )
    })

    const exit = await run(['quick'], OK, {}, { clock })
    expect(writes).toEqual([{ add: ['risk:red'], remove: ['risk:green'] }])
    expect.soft(states()['publish']).toBe('ok')
    expect(reads).toEqual([startAt, resetAt])
    expect(exit).toBe(0)
  })

  it.each([1, 2])(
    'AC3 accepts one unique escalation marker after reset (matches=%i)',
    async count => {
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `${QUICK}    escalate: { needs-decision: { do: stop, comment: 'Decision: {reason}' } }\n`,
      )
      const reads: number[] = []
      const comments: { id: number; body: string }[] = []
      hostProcess.mockImplementation(async (_, [, action, , raw]) => {
        if (action === 'comment-on-card') {
          const { marker, body } = JSON.parse(raw!)
          for (let id = 1; id <= count; id++) comments.push({ id, body: `${marker}\n${body}` })
          return quota(false)
        }
        if (action !== 'list-card-comments') return ready(action)
        reads.push(Date.now())
        return success(JSON.stringify([{ id: 0, body: 'Unrelated' }, ...comments]))
      })
      const review = () => fenced({ status: 'needs-decision', summary: 'waiting', reason: 'pick' })
      await run(['quick'], { ...OK, 'pair-process-review': review }, {}, { clock })
      expect(comments).toHaveLength(count)
      expect(reads).toEqual([resetAt])
      expect(states()['review']).toBe('needs-decision')
      expect(lines.some(line => /comment.*not written/i.test(line))).toBe(count !== 1)
    },
  )

  it('AC3 verifies the pinned head and finishes closure after an interrupted merge', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `${QUICK}  gate: { kind: gate, with: { checks: [head-unchanged] } }
  approval: { kind: approval }
  merge: { kind: merge }
`,
    )
    const target = { pr: 12, head: HEAD }
    const merges: unknown[] = []
    hostProcess.mockImplementation(async (_, [, action, , raw]) => {
      if (action === 'head') return success(JSON.stringify(HEAD))
      if (action === 'approval-target') return success(JSON.stringify(target))
      if (action === 'approval-notice') return success('{}')
      if (action === 'approval-answers')
        return success('[{"login":"maintainer","channel":"review","state":"APPROVED"}]')
      if (action === 'merge-resume') {
        const { pr, head } = JSON.parse(raw!)
        return success(
          JSON.stringify(pr === target.pr && head === target.head && Date.now() >= resetAt),
        )
      }
      if (action !== 'merge') return ready(action)
      const data = JSON.parse(raw!)
      merges.push({ ...data, at: Date.now() })
      if (!data.closureOnly) return quota(false)
      return success(
        JSON.stringify({ status: 'ok', summary: 'Closed', merged: true, mergeCommit: HEAD }),
      )
    })
    await run(['quick'], OK, {}, { clock })
    expect(states()['approval']).toBe('needs-decision')
    const exit = await run(['quick'], OK, {}, { clock })
    expect.soft(states()['merge']).toBe('ok')
    expect(merges).toMatchObject([
      { ...target, at: startAt },
      { ...target, closureOnly: true, at: resetAt },
    ])
    expect(exit).toBe(0)
  })

  it.each([
    { source: 'the quota probe', peer: false, cap: 70 },
    { source: 'a peer pause', peer: true, cap: 70 },
    { source: 'a peer pause', peer: true, cap: 5 },
  ])(
    'AC3 holds an ambiguous agent write with quota from $source and cap $cap (Q922-03)',
    async ({ peer, cap }) => {
      configureCap(cap)
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        reviewLoop.replace('kind: review', 'kind: review, retries: 2'),
      )
      let writes = 0
      const review = () => {
        if (++writes > 1) return REVIEWED
        if (peer) write('.pair/working/runs/.quota/reset-at', String(resetAt))
        return undefined
      }
      const invoke = () => run(['quick'], { ...OK, 'pair-process-review': review }, {}, { clock })

      expect(await invoke()).toBe(0)
      const saved = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
      expect.soft(saved.steps['rounds/review']).toMatchObject({
        state: 'needs-decision',
        round: 1,
        executions: 1,
      })
      expect.soft(saved.steps['rounds/review']?.attempts ?? []).toHaveLength(0)
      expect.soft(lines.join('\n')).toMatch(/reconcile.*host writes/i)

      vi.setSystemTime(resetAt)
      expect(await invoke()).toBe(0)
      expect(writes).toBe(1)
    },
  )

  it('AC5 refuses a negative cap before preflight', async () => {
    configureCap(-1)
    const readCard = vi.fn(async () => ({ title: 'A card' }))
    await expect(run(['quick'], OK, {}, { clock, readCard })).rejects.toThrow(
      'engine.rateLimitWaitCapMinutes',
    )
    expect(readCard).not.toHaveBeenCalled()
    expect(launched).toHaveLength(0)
  })

  it.each([0, 9])('AC5 parks a CI gate beyond a %i min cap and resumes it at reset', async cap => {
    configureCap(cap)
    quotaOnCi()
    const invoke = () => run(['quick'], OK, {}, { clock })
    expect(await invoke()).toBe(0)
    expect(Date.now()).toBe(startAt)
    expect(lines.join('\n')).toMatch(/parked.*(?:rate limit|quota).*09:15/i)
    expect(lines.join('\n')).toMatch(/resume.*pair-cli run quick --card 627/i)
    expect(states()['ci']).not.toBe('failed')
    // An early resume sees the same reset before preflight.
    expect(await invoke()).toBe(0)
    expect(launched).toHaveLength(2)
    expect(Date.now()).toBe(startAt)
    vi.setSystemTime(resetAt)
    expect(await invoke()).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
    ])
    expect(states()['ci']).toBe('ok')
  })

  it('AC5 AC8 reports the wait when a raised cap permits a 71-minute pause', async () => {
    configureCap(75)
    const reset = startAt + 71 * 60_000
    quotaOnCi(reset)
    expect(await run(['quick'], OK, {}, { clock })).toBe(0)
    expect(Date.now()).toBe(reset)
    expect(states()['ci']).toBe('ok')
    expect(lines.join('\n')).toMatch(waitSummary)
  })

  it('AC5 parks the active and queued cards above the default cap and resumes both', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', QUICK + '    when: { status: [Ready] }\n')
    const reset = startAt + 71 * 60_000
    hostProcess.mockImplementation(async (_, [, action]) => {
      if (action !== 'workflow-card') return ready(action)
      return Date.now() < reset ? quota(true, reset) : success('{"labels":[],"boardState":"Ready"}')
    })
    const batch = () =>
      run(['quick'], OK, { card: '627,628', parallel: 1 }, { readSelection, clock })
    expect(await batch()).toBe(0)
    expect(Date.now() - startAt).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual(['pair-process-implement'])
    expect(batchSummary()).toMatchObject({
      totals: { parked: 2 },
      cards: ['627', '628'].map(id => ({
        id,
        outcome: 'parked',
        reason: expect.stringMatching(/(?:rate limit|quota).*10:16/i),
      })),
    })
    expect(lines.join('\n')).toMatch(/resume.*parked/i)
    vi.setSystemTime(reset)
    expect(await batch()).toBe(0)
    expect(batchSummary()).toMatchObject({ totals: { done: 2 } })
    expect(launched).toHaveLength(4)
  })

  it.each([
    { elapsed: 120_000, remaining: 480_000 },
    { elapsed: 660_000, remaining: 0 },
  ])(
    'AC7 relaunch after $elapsed ms waits $remaining ms before preflight',
    async ({ elapsed, remaining }) => {
      const interrupt = async () => {
        throw new Error('interrupted')
      }
      const readLimited = async () => {
        throw Object.assign(new Error('quota'), { kind: 'quota', resetAt, replaySafe: true })
      }
      await expect
        .soft(
          run(['quick'], OK, {}, { readCard: readLimited, clock: { ...clock, sleep: interrupt } }),
        )
        .rejects.toThrow('interrupted')
      // Only the project files survive a new driver process.
      vi.resetModules()
      const { handleRunCommand: relaunch } = await import('./handler.js')
      vi.setSystemTime(startAt + elapsed)
      const preflight: number[] = []
      const readCard = async () => {
        preflight.push(Date.now())
        return { title: 'A card' }
      }
      const command = parseRunCommand({ card: '627', cwd: project }, ['quick'])
      expect(await relaunch(command, fs, deps(OK, { clock, readCard }))).toBe(0)
      expect(preflight).toEqual([startAt + elapsed + remaining])
      expect(Date.now()).toBe(startAt + elapsed + remaining)
      expect(launched.map(one => skillOf(one.promptText))).toEqual([
        'pair-process-implement',
        'pair-process-review',
      ])
      expect(states()['review']).toBe('ok')
    },
  )
})

describe('workflow loops (#670)', () => {
  const loop = reviewLoop
  const findings = [{ id: 'f', severity: 'Major', title: 'gap', blocking: true, origin: 'new' }]
  const failedReview = fenced({
    status: 'failed',
    summary: 'gap',
    verdict: 'changes-requested',
    reviewedHead: HEAD,
    reportPath: '.pair/working/reviews/12/report.md',
    findings,
  })
  const fixed = fenced({
    status: 'ok',
    summary: 'fixed',
    head: HEAD,
    resolutions: [{ id: 'f', status: 'resolved', reason: 'fixed' }],
  })

  it('parks at max, requires more rounds, then finishes', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', loop)
    let reviews = 0
    const skills = {
      ...OK,
      'pair-process-review': () => (++reviews === 1 ? failedReview : REVIEWED),
      'pair-process-fix': () => fixed,
    }
    expect(await run(['quick'], skills)).toBe(0)
    expect(lines.join('\n')).not.toContain('last until:')
    expect(states()).toMatchObject({
      rounds: 'exhausted',
      'rounds/review': 'failed',
      'rounds/fix': 'ok',
    })
    launched.length = 0
    hostProcess.mockReset().mockResolvedValue(success())
    expect(await run(['quick'], skills)).toBe(0)
    expect(launched).toHaveLength(0)
    expect(await run(['quick'], skills, { moreRounds: '1' })).toBe(0)
    expect(states()).toMatchObject({ rounds: 'ok', 'rounds/review': 'ok' })
    expect(
      JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))).loops.rounds.grants[0],
    ).toMatchObject({ rounds: 1 })
  })

  it('refreshes a blocked loop review on the same PR and round', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', loop)
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    const head = 'b'.repeat(40)
    const blocked = fenced({
      status: 'blocked',
      summary: 'PR advanced before review',
      reason: 'head moved',
    })
    expect(await run(['quick'], { ...OK, 'pair-process-review': () => blocked })).toBe(0)
    hostProcess.mockImplementation(async (bin, args) => {
      if (bin === 'git') return success(args[0] === 'rev-parse' ? head : '')
      if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head }))
      return success('{}')
    })
    launched.length = 0
    expect(
      await run(['quick'], {
        ...OK,
        'pair-process-review': () => blocked,
      }),
    ).toBe(0)
    expect(launched[0]?.promptText).toContain(head)
    expect(JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))).loops.rounds.round).toBe(1)
  })

  it('requeues a moved loop review in the same batch without another round grant', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      write('.pair/adoption/tech/workflows/quick.yaml', loop)
      write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
      write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
      const head = 'b'.repeat(40)
      hostProcess.mockImplementation(async (bin, args) => {
        if (bin === 'git') return success(args[0] === 'rev-parse' ? head : '')
        if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head }))
        return success('{}')
      })
      const reviews: string[] = []
      const skills = {
        ...OK,
        'pair-process-review': (input: { cwd: string; promptText: string }) => {
          if (basename(input.cwd) !== '627') return REVIEWED
          reviews.push(input.promptText)
          return reviews.length === 1
            ? fenced({
                status: 'blocked',
                summary: 'PR advanced before review',
                reason: 'head moved',
              })
            : REVIEWED.replace(HEAD, head)
        },
      }
      const readSelection = async () => ({
        cards: ['627', '628'].map(id => ({
          id,
          title: id,
          body: '',
          labels: [],
          boardState: null,
          closed: false,
          prerequisites: id === '628' ? ['627'] : [],
        })),
      })
      const batch = run(
        ['quick'],
        skills,
        { card: '627,628' },
        {
          readSelection,
          readResultFacts: async step => ({
            head: step.inputs['card'] === '627' && reviews.length > 1 ? head : HEAD,
          }),
        },
      )
      await vi.waitFor(() => expect(states()['rounds/review']).toBe('blocked'))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await batch).toBe(0)
      expect(reviews).toHaveLength(2)
      expect(reviews[1]).toContain(head)
      expect(states()['rounds']).toBe('ok')
      const { round, grants } = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))).loops
        .rounds
      expect(round).toBe(1)
      expect(grants).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('pauses the batch on exhausted engine credits and retries the same review after backoff', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      write('.pair/adoption/tech/workflows/quick.yaml', loop)
      const runIteration = deps(OK).workflow.runIteration!
      let funded = false
      let creditFaults = 0
      const batch = run(
        ['quick'],
        OK,
        { card: '627,628' },
        {
          readSelection: async () => ({
            cards: ['627', '628'].map(id => ({
              id,
              title: id,
              body: '',
              labels: [],
              boardState: null,
              closed: false,
              prerequisites: id === '628' ? ['627'] : [],
            })),
          }),
          runIteration: async input => {
            if (!funded && skillOf(input.promptText) === 'pair-process-review') {
              creditFaults++
              return {
                outcome: 'failed',
                detail:
                  'terminal event: Your workspace is out of credits. Add credits to continue.',
                process: { exitCode: 1, signal: null, elapsedMs: 10, stderrTail: [] },
              }
            }
            return runIteration(input)
          },
        },
      )
      await vi.waitFor(() => expect(states()['rounds/review']).toBe('blocked'))
      await vi.advanceTimersByTimeAsync(240_000)
      expect(creditFaults).toBe(1)
      funded = true
      await vi.advanceTimersByTimeAsync(90_000)
      expect(await batch).toBe(0)
      const saved = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
      expect(saved.loops?.['rounds']?.round).toBe(1)
      expect(saved.steps['rounds/review']?.attempts).toHaveLength(1)
      expect(states()['rounds/review']).toBe('ok')
    } finally {
      vi.useRealTimers()
    }
  })

  it('grants a round to the waiting batch and resumes it from the saved loop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      write('.pair/adoption/tech/workflows/quick.yaml', loop)
      const statSync = fs.statSync.bind(fs)
      const content = fs.readFileSync.bind(fs)
      vi.spyOn(fs, 'statSync').mockImplementation(path => ({
        ...statSync(path),
        ...(path.endsWith('/state.json') && { size: content(path).length }),
      }))
      let waiting = false
      vi.mocked(acquireRunLock).mockImplementation(dir => {
        if (!dir.endsWith('/batch-wait')) return { kind: 'acquired', release }
        if (waiting) return { kind: 'run-locked' }
        waiting = true
        return {
          kind: 'acquired',
          release: () => {
            waiting = false
          },
        }
      })
      let reviews = 0
      const skills = {
        ...OK,
        'pair-process-review': ({ cwd }: { cwd: string }) =>
          basename(cwd) === '627' && ++reviews === 1 ? failedReview : REVIEWED,
        'pair-process-fix': () => fixed,
      }
      const readSelection = async () => ({
        cards: ['627', '628'].map(id => ({
          id,
          title: id,
          body: '',
          labels: [],
          boardState: null,
          closed: false,
          prerequisites: id === '628' ? ['627'] : [],
        })),
      })
      const batch = run(['quick'], skills, { card: '627,628' }, { readSelection })
      await vi.waitFor(() => expect(waiting).toBe(true))
      const read = vi.spyOn(fs, 'readFileSync')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(read.mock.calls.some(([path]) => path.endsWith('/state.json'))).toBe(false)
      read.mockRestore()
      expect(reviews).toBe(1)
      expect(launched.some(launch => basename(launch.cwd) === '628')).toBe(false)
      expect(await run(['quick'], skills, { moreRounds: '1' })).toBe(0)
      expect(reviews).toBe(1)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(reviews).toBe(2)
      expect(await batch).toBe(0)
      expect(launched.some(launch => basename(launch.cwd) === '628')).toBe(true)
      expect(lines.join('\n')).not.toContain('Summary:')
      expect(waiting).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['escalate', 'fail'])(
    'reports exhaustion and the last until outcome on %s (#670-exhaustion-message)',
    async action => {
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        loop.replace('on-max: escalate', `on-max: ${action}`),
      )
      await run(
        ['quick'],
        {
          ...OK,
          'pair-process-review': () => failedReview,
          'pair-process-fix': () => fixed,
        },
        { verbose: true },
      )
      const output = lines.join('\n')
      expect(output).toContain('loop rounds reached 1 rounds')
      expect(output).toContain('gap')
      expect(output).toContain(action === 'escalate' ? '--more-rounds <n>' : '--restart')
    },
  )

  it('reports a later blocked step after a loop continues past exhaustion (#728 AC-6, AC-13)', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      loop.replace('on-max: escalate', 'escalate: { exhausted: continue }') +
        `  fallback:
    kind: implement
    escalate: { blocked: stop }
  later: { kind: review }
`,
    )
    let implementations = 0
    const skills = {
      ...OK,
      'pair-process-implement': () =>
        ++implementations === 2
          ? fenced({ status: 'blocked', summary: 'registry unavailable', reason: 'expired token' })
          : IMPLEMENTED,
      'pair-process-review': () => (implementations === 1 ? failedReview : REVIEWED),
      'pair-process-fix': () => fixed,
    }
    const exit = await run(['quick'], skills)
    expect(exit, lines.join('\n')).toBe(0)
    expect(states()).toMatchObject({ rounds: 'exhausted', fallback: 'blocked', later: 'pending' })
    const ending = lines.find(line => line.startsWith('  Run: '))
    expect(ending).toContain('parked at step fallback')
    expect(ending).toContain('registry unavailable (expired token)')
    expect(ending).not.toContain('--more-rounds')

    launched.length = 0
    expect(await run(['quick'], skills)).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
    ])
    expect(states()).toMatchObject({ rounds: 'exhausted', fallback: 'ok', later: 'ok' })
  })

  it('applies a configuration max override to the loop id', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', loop)
    write(
      '.pair/adoption/tech/configurations/loop.yaml',
      'version: 1\nname: loop\ndefaults: { engine: claude }\nsteps: { rounds: { max: 1 } }\n',
    )
    let reviews = 0
    const skills = {
      ...OK,
      'pair-process-review': () => (++reviews === 1 ? failedReview : REVIEWED),
      'pair-process-fix': () => fixed,
    }
    expect(
      await run(['quick'], skills, {
        config: 'loop',
        configOverride: '{"steps":{"rounds":{"max":2}}}',
      }),
    ).toBe(0)
    const state = JSON.parse(fs.readFileSync(join(runDir(), 'state.json')))
    expect(state.loops.rounds).toMatchObject({ max: 2, round: 2 })
    expect(state.steps.rounds.state).toBe('ok')
  })
})

describe('the run directory (AC-7)', () => {
  it('holds the frozen workflow and the state, and keeps using the frozen copy when the file changes', async () => {
    const failing = () => fenced({ status: 'failed', summary: 'gate red' })
    await run(['quick'], { ...OK, 'pair-process-implement': failing })
    expect(fs.readFileSync(join(runDir(), 'workflow.yaml'))).toBe(QUICK)
    expect(fs.existsSync(join(runDir(), 'state.json'))).toBe(true)

    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('  review:\n    kind: review\n', ''),
    )
    expect(await run(['quick'])).toBe(0)
    expect(
      lines.some(
        line => line.startsWith('  Warning: ') && line.includes('changed after this run started'),
      ),
    ).toBe(true)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('exits at once when another live process holds the run', async () => {
    vi.mocked(acquireRunLock).mockReturnValue({ kind: 'run-locked', pid: 42, host: 'worker' })
    expect(await run(['quick'])).toBe(1)
    expect(lines.some(line => line.startsWith('  run-locked: pid 42 on worker'))).toBe(true)
    expect(launched).toEqual([])
    expect(fs.existsSync(join(runDir(), 'state.json'))).toBe(false)
  })

  it('releases the lock when the run ends', async () => {
    await run(['quick'])
    expect(release).toHaveBeenCalled()
  })
})

describe('refusals before any launch (design §8)', () => {
  it.each([
    ['a card the tracker does not have', 'missing', 'card-not-found: card 627'],
    ['a closed card', 'closed', 'card-closed: card 627 is closed'],
  ] as const)('refuses %s', async (_name, card, message) => {
    await expect(run(['quick'], OK, {}, { readCard: async () => card })).rejects.toThrow(message)
    expect(launched).toEqual([])
    expect(fs.existsSync(runDir())).toBe(false)
  })

  it('refuses when the engine is not installed', async () => {
    await expect(run(['quick'], OK, {}, { engineAvailable: () => false })).rejects.toThrow(
      "Engine 'claude' is not installed or not on PATH",
    )
    expect(launched).toEqual([])
  })

  it('refuses a workflow that is neither a file nor a known name', async () => {
    await expect(run(['nowhere'])).rejects.toThrow(
      "workflow-not-found: 'nowhere' is neither a workflow file nor a workflow name",
    )
  })
})

describe('engine environment declaration (#919)', () => {
  afterEach(() => vi.unstubAllEnvs())

  const declare = (declared: object = {}) =>
    write(
      '.pair/adoption/tech/engine-environment.json',
      JSON.stringify({ enabled: true, ...declared }),
    )
  const environmentLines = () => lines.filter(line => line.includes('Engine environment'))

  it('AC4: a multi-step run names the removed variables once, before the first launch, never a value', async () => {
    declare()
    vi.stubEnv('NPM_TOKEN', 'sentinel-value')
    let atFirstLaunch: string[] | undefined

    expect(
      await run(['quick'], {
        ...OK,
        'pair-process-implement': () => {
          atFirstLaunch = environmentLines()
          return IMPLEMENTED
        },
      }),
    ).toBe(0)

    expect(launched).toHaveLength(2)
    expect(environmentLines()).toHaveLength(1)
    expect(environmentLines()).toEqual(atFirstLaunch)
    expect(environmentLines()[0]).toMatch(/\bNPM_TOKEN\b/)
    expect(lines.join('\n')).not.toContain('sentinel-value')
  })

  it.each([
    ['a step', 'steps: { review: { engine: codex } }', ''],
    [
      'the supervisor',
      'supervisor: { engine: codex }',
      'supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }\n',
    ],
  ])(
    'AC4: marks a variable removed from one engine only when %s runs on another',
    async (_, settings, supervisor) => {
      declare()
      for (const name of ['ANTHROPIC_API_KEY', 'NPM_TOKEN', 'OPENAI_API_KEY'])
        vi.stubEnv(name, 'stub')
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        QUICK.replace('steps:', `${supervisor}steps:`),
      )
      write(
        '.pair/adoption/tech/workflows/supervisor.yaml',
        'version: 1\nname: supervisor\nsteps:\n  assist: { kind: generic, skill: my-skill }\n',
      )
      write(
        '.pair/adoption/tech/configurations/mixed.yaml',
        `version: 1\nname: mixed\ndefaults: { engine: claude }\n${settings}\n`,
      )

      await run(
        ['quick'],
        {},
        { config: 'mixed' },
        {
          runIteration: async ({ promptText }) => ({
            outcome: 'success',
            detail: 'terminal event: success',
            lastMessage: skillOf(promptText) === 'pair-process-implement' ? IMPLEMENTED : REVIEWED,
          }),
        },
      )

      expect(environmentLines()).toHaveLength(1)
      const names = environmentLines()[0]!.split(/removed |, /)
      expect(names).toEqual(
        expect.arrayContaining([
          'ANTHROPIC_API_KEY (codex)',
          'NPM_TOKEN',
          'OPENAI_API_KEY (claude)',
        ]),
      )
    },
  )

  it('AC4: says so when the protection removed nothing', async () => {
    declare({ allow: ['*'] })
    await run(['quick'])
    expect(environmentLines()).toEqual([expect.stringContaining('nothing removed')])
  })

  it('AC8: prints no environment line without the opt-in', async () => {
    vi.stubEnv('NPM_TOKEN', 'stub')
    await run(['quick'])
    expect(environmentLines()).toEqual([])
  })

  it('gives the recovery hint for the failed step only, not for one that recovered on retry', async () => {
    declare()
    vi.stubEnv('NPM_TOKEN', 'stub')
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('kind: implement', 'kind: implement\n    retries: 1'),
    )
    let implementations = 0

    // #918: the retry backs off; this clock does not wait.
    const clock = { now: () => Date.now(), sleep: async () => {} }
    await run(
      ['quick'],
      {
        ...OK,
        'pair-process-implement': () => (++implementations === 1 ? undefined : IMPLEMENTED),
        'pair-process-review': () => undefined,
      },
      {},
      { clock },
    )

    expect(states()).toMatchObject({ implement: 'ok', review: 'failed' })
    expect(lines.filter(line => line.includes('ran without'))).toEqual([
      expect.stringContaining('Step review '),
    ])
  })

  it('refuses an invalid declaration before any launch, without printing a value', async () => {
    write(
      '.pair/adoption/tech/engine-environment.json',
      '{"enabled":true,"allow":["NPM_TOKEN=sentinel-value"]}',
    )

    expect(await run(['quick'])).toBe(1)
    expect(launched).toEqual([])
    expect(fs.existsSync(runDir())).toBe(false)
    expect(lines.join('\n')).toContain('.pair/adoption/tech/engine-environment.json')
    expect(lines.join('\n')).not.toContain('sentinel-value')
  })
})

describe('workflow resolution (design §7)', () => {
  it('takes the argument as a path when it is an existing file', async () => {
    write('flows/quick.yaml', QUICK.replace('  review:\n    kind: review\n', ''))
    expect(await run(['flows/quick.yaml'])).toBe(0)
    expect(launched).toHaveLength(1)
    expect(states()).toEqual({ implement: 'ok' })
  })

  it('falls back to the portable Quick when there is no adopted copy', async () => {
    fs.rmSync(join(project, '.pair/adoption/tech/workflows'), { recursive: true, force: true })
    expect(await run(['quick'], OK, { dryRun: true })).toBe(0)
    expect(lines.some(line => line.includes('/workflow-examples/quick.yaml'))).toBe(true)
    expect(lines.join('\n')).not.toContain('target:pr')
  })
})

describe('quick: implement, review, fix (#708 AC-8)', () => {
  const FIXED = fenced({ status: 'ok', summary: 'fixed', head: HEAD, resolutions: [] })
  const CHANGES = fenced({
    status: 'failed',
    summary: '1 blocking',
    reason: 'blocking-findings',
    verdict: 'changes-requested',
    reviewedHead: HEAD,
    reportPath: '.pair/working/reviews/12/report.md',
    findings: [{ id: 'F1', severity: 'Major', title: 't', blocking: true, origin: 'new' }],
  })
  const quick = () =>
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `${QUICK.replace('kind: review', 'kind: review\n    on-failed: continue')}  fix:\n    kind: fix\n`,
    )

  it.each([
    ['approves', REVIEWED],
    ['finds a blocking finding', CHANGES],
  ])('runs the three steps in order when the review %s', async (_name, review) => {
    quick()
    const skills = { ...OK, 'pair-process-review': () => review, 'pair-process-fix': () => FIXED }
    expect(await run(['quick'], skills)).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
      'pair-process-fix',
    ])
  })
})

it.each(['top-level', 'loop'] as const)(
  'answers the stopped %s approval after continuing an earlier one (R747-04)',
  async placement => {
    const prefix = `version: 1
name: approvals
steps:
  advisory: { kind: approval, escalate: { needs-decision: { do: continue, comment: Advisory } } }
`
    const blocking =
      placement === 'loop'
        ? `  round:
    kind: loop
    until: required
    max: 1
    on-max: fail
    steps:
      required: { kind: approval }
`
        : '  required: { kind: approval }\n'
    const file = '.pair/adoption/tech/workflows/approvals.yaml'
    write(file, prefix + blocking)
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    const answer = vi.fn((data: Record<string, unknown>) =>
      data['flag'] ? [{ ...(data['flag'] as object), login: 'maintainer', channel: 'flag' }] : [],
    )
    hostProcess.mockImplementation(async (_bin, args) => {
      const [, action, , raw] = args
      if (action === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
      if (action === 'approval-answers')
        return success(JSON.stringify(answer(JSON.parse(raw ?? '{}'))))
      return success('{}')
    })
    const required = placement === 'loop' ? 'round/required' : 'required'
    const id = 'approvals-627'
    expect(await run(['approvals'])).toBe(0)
    expect(states(id)).toMatchObject({ advisory: 'needs-decision', [required]: 'needs-decision' })

    // Resuming uses the frozen policy from the first invocation.
    write(file, prefix.replace(/advisory: .*/, 'advisory: { kind: approval }') + blocking)
    expect(await run(['approvals'], OK, { approve: '627' }), lines.join('\n')).toBe(0)
    expect(states(id)).toMatchObject({ advisory: 'needs-decision', [required]: 'ok' })
    expect(answer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        flag: expect.objectContaining({ verdict: 'approved' }),
      }),
    )
  },
)

it('#701 F-16 resumes the emitted batch command and releases the dependent', async () => {
  write(
    '.pair/adoption/tech/workflows/approvals.yaml',
    `version: 1
name: approvals
select: { filter: { status: [Ready] } }
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers')
      return success(
        JSON.stringify([{ verdict: 'approved', login: 'maintainer', channel: 'flag' }]),
      )
    return success('{}')
  })
  let status = 'Ready'
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: ['9', '10'].map(id => ({
      id,
      title: id,
      body: '',
      labels: [],
      assignees: [],
      status: id === '9' ? status : 'Ready',
      boardState: id === '9' ? status : 'Ready',
      closed: false,
      prerequisites: id === '10' ? ['9'] : [],
    })),
  })
  await handleRunCommand(
    parseRunCommand({ cwd: project, root: '1', restart: true }, ['approvals']),
    fs,
    deps(OK, { readSelection }),
  )
  const command = lines.find(line => line.trim().startsWith('pair-cli run '))?.trim()
  expect(command).toBe('pair-cli run approvals --root 1 --cwd /project')
  status = 'Review'
  const words = command!.split(' ')
  await handleRunCommand(
    parseRunCommand({ root: words[4]!, cwd: words[6]! }, [words[2]!]),
    fs,
    deps(OK, { readSelection }),
  )
  expect(states('approvals-9')['approval']).toBe('ok')
  expect(states('approvals-10')['approval']).toBe('needs-decision')
})

it('#701 F-20 finishes an approval-only batch with dependency reads', async () => {
  write(
    '.pair/adoption/tech/workflows/approvals.yaml',
    `version: 1
name: approvals
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers') return success('[]')
    return success('{}')
  })
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: ['9', '10'].map(id => ({
      id,
      title: id,
      body: '',
      labels: [],
      status: 'Ready',
      boardState: 'Ready',
      closed: false,
      prerequisites: id === '10' ? ['9'] : [],
    })),
    readDependencies: async ids => ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
    readClosed: async () => [],
    readMerged: async () => [],
  })
  vi.useFakeTimers()
  try {
    const running = handleRunCommand(
      parseRunCommand({ cwd: project, root: '1' }, ['approvals']),
      fs,
      deps(OK, { readSelection }),
    )
    let finished = false
    void running.then(() => {
      finished = true
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(finished).toBe(true)
    expect(lines.join('\n')).toContain('1 cards waiting for the approval of #9')
    expect(lines.join('\n')).toContain('pair-cli run approvals --root 1')
  } finally {
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

it('#701 F-19 omits a consumed rounds grant on approval resume', async () => {
  write(
    '.pair/adoption/tech/workflows/approvals.yaml',
    `version: 1
name: approvals
select: { filter: { status: [Ready] } }
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 1
    on-max: escalate
    steps:
      review: { kind: review }
      fix: { kind: fix }
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers')
      return success(
        JSON.stringify([{ verdict: 'approved', login: 'maintainer', channel: 'flag' }]),
      )
    return success('{}')
  })
  let status = 'Ready'
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: ['9', '10'].map(id => ({
      id,
      title: id,
      body: '',
      labels: [],
      assignees: [],
      status: id === '9' ? status : 'Ready',
      boardState: id === '9' ? status : 'Ready',
      closed: false,
      prerequisites: id === '10' ? ['9'] : [],
    })),
  })
  let reviews = 0
  const skills = {
    ...OK,
    'pair-process-review': () =>
      ++reviews === 1
        ? fenced({
            status: 'failed',
            summary: 'gap',
            verdict: 'changes-requested',
            reviewedHead: HEAD,
            findings: [{ id: 'f', severity: 'Major', title: 'gap', blocking: true, origin: 'new' }],
          })
        : REVIEWED,
    'pair-process-fix': () =>
      fenced({
        status: 'ok',
        summary: 'fixed',
        head: HEAD,
        resolutions: [{ id: 'f', status: 'resolved', reason: 'fixed' }],
      }),
  }
  await handleRunCommand(
    parseRunCommand({ cwd: project, card: '9' }, ['approvals']),
    fs,
    deps(skills, { readSelection }),
  )
  lines.length = 0
  await handleRunCommand(
    parseRunCommand({ cwd: project, root: '1', moreRounds: '1' }, ['approvals']),
    fs,
    deps(skills, { readSelection }),
  )
  const command = lines.find(line => line.trim().startsWith('pair-cli run '))?.trim()
  expect(command, lines.join('\n')).toBe('pair-cli run approvals --root 1 --cwd /project')
  status = 'Review'
  const words = command!.split(' ')
  await handleRunCommand(
    parseRunCommand({ root: words[4]!, cwd: words[6]! }, [words[2]!]),
    fs,
    deps(skills, { readSelection }),
  )
  expect(states('approvals-9')['approval']).toBe('ok')
  expect(states('approvals-10')['approval']).toBe('needs-decision')
})

it('#701 F-18 resumes a dash-prefixed workflow path', async () => {
  write(
    '-folder/approvals.yaml',
    `version: 1
name: approvals
select: { filter: { status: [Ready] } }
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers')
      return success(
        JSON.stringify([{ verdict: 'approved', login: 'maintainer', channel: 'flag' }]),
      )
    return success('{}')
  })
  let status = 'Ready'
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: ['9', '10'].map(id => ({
      id,
      title: id,
      body: '',
      labels: [],
      assignees: [],
      status: id === '9' ? status : 'Ready',
      boardState: id === '9' ? status : 'Ready',
      closed: false,
      prerequisites: id === '10' ? ['9'] : [],
    })),
  })
  await handleRunCommand(
    parseRunCommand({ cwd: project, root: '1', restart: true }, ['-folder/approvals.yaml']),
    fs,
    deps(OK, { readSelection }),
  )
  const command = lines.find(line => line.trim().startsWith('pair-cli run '))?.trim()
  expect(command).toBe('pair-cli run --root 1 --cwd /project -- -folder/approvals.yaml')
  status = 'Review'
  const words = command!.split(' ')
  await handleRunCommand(
    parseRunCommand({ root: words[3]!, cwd: words[5]! }, [words[7]!]),
    fs,
    deps(OK, { readSelection }),
  )
  expect(states('approvals-9')['approval']).toBe('ok')
  expect(states('approvals-10')['approval']).toBe('needs-decision')
})

it('#701 F-10 answers a parked approval after the card enters Review', async () => {
  write(
    '.pair/adoption/tech/workflows/approvals.yaml',
    `version: 1
name: approvals
select: { filter: { status: [Ready] } }
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers')
      return success(
        JSON.stringify([{ verdict: 'approved', login: 'maintainer', channel: 'flag' }]),
      )
    return success('{}')
  })
  let status = 'Ready'
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: [
      {
        id: '627',
        title: 'Story',
        body: '',
        labels: [],
        assignees: [],
        status,
        boardState: status,
        closed: false,
        prerequisites: [],
      },
    ],
  })
  expect(await run(['approvals'], OK, {}, { readSelection })).toBe(0)
  expect(states('approvals-627')).toMatchObject({ approval: 'needs-decision' })
  status = 'Review'
  expect(await run(['approvals'], OK, {}, { readSelection })).toBe(0)
  expect(states('approvals-627')).toMatchObject({ approval: 'ok' })
})

it.each([
  'unchanged',
  'moved',
  'returned',
  'gate',
  'parked',
  'answer-race',
  'dirty',
  'divergent',
  'fix',
  'no-route',
] as const)(
  'replays only a changed review boundary (%s, 726-ac4-head-move-resume)',
  async scenario => {
    const moved = scenario !== 'unchanged'
    const newHead = scenario === 'returned' ? HEAD : 'b'.repeat(40)
    const fixedHead = 'c'.repeat(40)
    let currentHead = HEAD
    let localHead = HEAD
    let obstacle: string | undefined
    let moveAt = scenario === 'gate' ? 'head' : undefined
    let notices = 0
    let gates = 0
    const delivery = '.pair/adoption/tech/workflows/delivery.yaml'
    // these host contracts drive alignment and merge, not classification
    const definition = (deliveryDefinition as string)
      .replace(/^ {6}classify:\n(?: {8}.*\n)+/m, '')
      .replace(/^ {2}final-classify:\n(?: {4}.*\n)+/m, '')
    write(
      delivery,
      scenario === 'no-route' ? definition.replace(/^ {4}on-resume:.*\n/gm, '') : definition,
    )
    write(
      '.pair/adoption/tech/way-of-working.md',
      `### Custom Gate Registry

| Order | Key | Gate | Command | Scope Key | Target | Required | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | adopted | PR gate | \`check-pr\` | quality | pr | Yes | Project gate |
`,
    )
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Fixture host bridge\n')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    write('.claude/skills/pair-capability-align-pr/SKILL.md', '# Align')
    const moveFailure = { status: 'failed', reason: 'head-moved', summary: 'PR head moved' }
    const respond = (action: string | undefined, data: { flag?: object; head?: string }) => {
      switch (action) {
        case 'base-update':
          return 'current'
        case 'ci':
          return 'green'
        case 'head':
          return currentHead
        case 'approval-target':
          return { pr: 12, head: currentHead }
        case 'approval-notice':
          notices++
          return {}
        case 'approval-answers':
          return data.flag ? [{ ...data.flag, login: 'maintainer', channel: 'flag' }] : []
        case 'merge':
          if (data.head !== currentHead) return moveFailure
          expect(data).toMatchObject({ head: currentHead, approvedBy: 'maintainer', pr: 12 })
          return { status: 'ok', summary: 'Merged and closed', merged: true, mergeCommit: HEAD }
        default:
          throw new Error('Unknown action ' + action)
      }
    }
    const git = (args: readonly string[]) => {
      if (args[0] === 'status') return success(obstacle === 'dirty' ? '?? local-work' : '')
      if (args[0] === 'rev-parse')
        return success(args.includes('FETCH_HEAD') ? currentHead : localHead)
      if (args[0] === 'symbolic-ref') return success('refs/heads/feature/US-627-x')
      if (args[0] === 'merge-base')
        return { ...success(), status: obstacle === 'divergent' ? 1 : 0 }
      if (args[0] === 'merge') {
        expect(args).toEqual(['merge', '--ff-only', currentHead])
        expect(obstacle).toBeUndefined()
        localHead = currentHead
      }
      return success()
    }
    hostProcess.mockImplementation(async (bin, args, cwd) => {
      if (bin === 'sh') {
        expect(args).toEqual(['-c', 'check-pr'])
        expect(cwd).toBe(join(project, 'worktrees/627'))
        gates++
        return success()
      }
      if (bin === 'git') return git(args)
      expect(bin).toBe(process.execPath)
      if (args[1] === 'workflow-cards')
        return success(
          JSON.stringify({
            cards: [
              {
                id: '627',
                title: 'Story',
                body: '',
                labels: [],
                assignees: [],
                boardState: 'Ready',
                closed: false,
              },
            ],
          }),
        )
      const [, action, card, raw] = args
      expect(card).toBe('627')
      if (action === moveAt) {
        currentHead = newHead
        moveAt = undefined
        if (action === 'merge') return success(JSON.stringify(moveFailure))
        if (action === 'approval-answers') return success(JSON.stringify({ reason: 'head-moved' }))
      }
      return success(JSON.stringify(respond(action, JSON.parse(raw ?? '{}'))))
    })

    const runUntilHeadChanges = async () => {
      expect(await run(['delivery']), lines.join('\n')).toBe(scenario === 'gate' ? 1 : 0)
      if (scenario === 'gate') {
        expect(states('delivery-627')).toMatchObject({ gate: 'failed', approval: 'pending' })
        expect(notices).toBe(0)
      } else {
        expect(gates).toBe(1)
        expect(states('delivery-627')).toMatchObject({
          gate: 'ok',
          approval: 'needs-decision',
          merge: 'pending',
        })
        expect(await run(['delivery'])).toBe(0)
        expect(notices).toBe(1)
        if (moved) {
          moveAt =
            new Map([
              ['parked', 'approval-target'],
              ['answer-race', 'approval-answers'],
            ]).get(scenario) ?? 'merge'
          expect(await run(['delivery'], OK, { approve: '627' })).toBe(1)
          expect(notices).toBe(1)
          if (scenario === 'dirty' || scenario === 'divergent') obstacle = scenario
        }
      }
    }
    await runUntilHeadChanges()
    if (scenario === 'no-route') {
      expect(await run(['delivery'])).toBe(1)
      expect(launched.map(one => skillOf(one.promptText))).toEqual([
        'pair-process-implement',
        'pair-process-review',
      ])
      return
    }
    const replayReview = async () => {
      const reviewInputs: string[] = []
      const fixInputs: string[] = []
      const recheck = {
        ...OK,
        'pair-process-review': (input: SpawnIterationInput) => {
          reviewInputs.push(input.promptText)
          return scenario === 'fix' && currentHead === newHead
            ? fenced({
                status: 'failed',
                summary: 'Replacement needs a fix',
                reason: 'blocking-findings',
                verdict: 'changes-requested',
                reviewedHead: newHead,
                reportPath: `.pair/working/reviews/12/${newHead}.md`,
                findings: [
                  {
                    id: 'F1',
                    severity: 'Major',
                    title: 'Regression',
                    blocking: true,
                    origin: 'new',
                  },
                ],
              })
            : REVIEWED.replaceAll(HEAD, currentHead)
        },
        'pair-process-fix': (input: SpawnIterationInput) => {
          fixInputs.push(input.promptText)
          localHead = fixedHead
          currentHead = fixedHead
          return fenced({ status: 'ok', summary: 'Fixed', head: fixedHead, resolutions: [] })
        },
      }
      if (obstacle !== undefined) {
        await expect(run(['delivery'], recheck)).rejects.toThrow('replay-worktree')
        expect(reviewInputs).toHaveLength(0)
        expect(localHead).toBe(HEAD)
        obstacle = undefined
      }
      expect(await run(['delivery'], recheck), lines.join('\n')).toBe(0)
      expect(reviewInputs).toHaveLength(scenario === 'fix' ? 2 : 1)
      expect(reviewInputs[0]).toContain(newHead)
      if (scenario === 'fix') {
        expect(fixInputs).toHaveLength(1)
        expect(fixInputs[0]).toContain(`- head: ${newHead}`)
        expect(fixInputs[0]).toContain('F1')
        expect(fixInputs[0]).toContain(`.pair/working/reviews/12/${newHead}.md`)
        expect(reviewInputs[1]).toContain(fixedHead)
      }
      expect(states('delivery-627')).toMatchObject({
        gate: 'ok',
        approval: 'needs-decision',
        merge: 'pending',
      })
      expect(notices).toBe(scenario === 'gate' ? 1 : 2)
    }
    if (moved) await replayReview()
    expect(await run(['delivery'], OK, { approve: '627' })).toBe(0)
    expect(states('delivery-627')).toMatchObject({ gate: 'ok', approval: 'ok', merge: 'ok' })
    for (const review of launched.filter(one => skillOf(one.promptText) === 'pair-process-review'))
      expect(review.promptText).toContain('- publication: first-and-approved')
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
      ...(moved ? ['pair-process-review'] : []),
      ...(scenario === 'fix' ? ['pair-process-fix', 'pair-process-review'] : []),
    ])
  },
)

const unfinishedMerge = {
  state: 'failed',
  reason: 'cascade-incomplete',
  outputs: { merged: true, mergeCommit: HEAD },
}
it.each([
  ['matching', unfinishedMerge, true, true],
  ['different', unfinishedMerge, false, false],
  // #921 AC6: a limit leaves the interrupted step pending.
  ['interrupted at a limit', { state: 'pending', interrupted: true }, true, true],
  ['never started', { state: 'pending' }, true, false],
] as const)(
  'resumes only unfinished closure on its already-merged PR (%s, #726 AC-4, F-921-01)',
  async (_, merge, matches, resumes) => {
    const file = '.pair/adoption/tech/workflows/closure.yaml'
    const text = `version: 1
name: closure
steps:
  implement: { kind: implement, retries: 1 }
  late: { kind: generic, skill: my-skill, when: { status: [Done] } }
  review: { kind: review }
  gate: { kind: gate, with: { checks: [head-unchanged] } }
  approval: { kind: approval }
  merge: { kind: merge, when: { status: [Review] } }
`
    write(file, text)
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    const dir = runDir('closure-627')
    await start({ files: fs, dir }, { file, text }, { card: '627' })
    const path = join(dir, 'state.json')
    const state = JSON.parse(fs.readFileSync(path))
    state.steps = {
      implement: {
        state: 'ok',
        executions: 2,
        attempts: [
          {
            attempt: 1,
            kind: 'crash',
            detail: 'Connection refused',
            elapsedMs: 12,
            exitCode: 1,
            signal: null,
            stderrTail: [],
            origin: { host: 'pair-run', engine: 'codex' },
          },
        ],
        outputs: { pr: 12, head: HEAD },
      },
      late: { state: 'skipped' },
      review: { state: 'ok', outputs: { reviewedHead: HEAD } },
      gate: { state: 'ok', outputs: { gatedHead: HEAD } },
      approval: {
        state: 'ok',
        outputs: { approvedPr: 12, approvedHead: HEAD, approvedBy: 'maintainer' },
      },
      merge,
    }
    fs.writeFileSync(path, JSON.stringify(state))
    const actions: string[] = []
    hostProcess.mockImplementation(async (_, args) => {
      const [, action, , raw] = args
      actions.push(String(action))
      const data = JSON.parse(raw ?? '{}')
      if (action === 'merge-resume')
        return success(
          JSON.stringify(matches && (raw === undefined || (data.pr === 12 && data.head === HEAD))),
        )
      expect(action).toBe('merge')
      expect(data).toMatchObject({ pr: 12, head: HEAD, closureOnly: true })
      return success(
        JSON.stringify({ status: 'ok', summary: 'Closed', merged: true, mergeCommit: HEAD }),
      )
    })
    const resumed = run(['closure'], {}, { telemetry: true }, { readCard: async () => 'closed' })
    if (resumes) {
      expect(await resumed).toBe(0)
      expect(states('closure-627')).toMatchObject({ late: 'skipped', merge: 'ok' })
      expect(actions.filter(action => action === 'merge')).toHaveLength(1)
      expect(lines.join('\n')).not.toContain('Process fault — implement attempt 1 (crash)')
      expect(fs.readFileSync(runLedger('closure-627'))).toContain('"diagnosis"')
    } else {
      await expect(resumed).rejects.toThrow('card-closed')
      expect(actions).not.toContain('merge')
    }
    expect(launched).toEqual([])
  },
)

describe('#737 T-4 supervisor host recovery (AC-7)', () => {
  it('keeps the existing escalation when no supervisor is declared', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `version: 1\nname: quick\nsteps:\n  implement: { kind: implement, escalate: { blocked: stop } }\n`,
    )
    const blocked = fenced({ status: 'blocked', summary: 'dirty worktree', reason: 'dirty' })
    expect(await run(['quick'], { 'pair-process-implement': () => blocked })).toBe(0)
    expect(launched).toHaveLength(1)
    expect(states()['implement']).toBe('blocked')
  })
})

it.each([
  ['opencode', undefined],
  ['claude', 'high'],
] as const)(
  '#704 F19: %s records only the effort its launcher can send',
  async (engine, effort) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      'version: 1\nname: quick\nsteps:\n  draft: { kind: generic, skill: pair-process-implement, retries: 0, escalate: { blocked: continue } }\n',
    )
    write(
      '.pair/adoption/tech/configurations/quick.yaml',
      `version: 1\nname: quick\ndefaults: { engine: ${engine}, effort: high }\n`,
    )
    const options = { telemetry: true, config: 'quick', approveProjectTrust: true }
    const skills = { 'pair-process-implement': () => undefined }
    expect(await run(['quick'], skills, options)).toBe(0)
    const ledger = runLedger()
    const read = () => JSON.parse(fs.readFileSync(ledger).split('\n')[0]!)
    const live = read()
    await fs.unlink(ledger)
    const launches = launched.length
    expect(await run(['quick'], skills, options)).toBe(0)
    expect(launched).toHaveLength(launches)
    expect([live.effort, read().effort]).toEqual([effort, effort])
  },
)

describe('telemetry, switched by flag (US-697 AC-5)', () => {
  const telemetryFile = () => runLedger()

  it('--telemetry records every step and the closing record in the retained directory', async () => {
    expect(await run(['quick'], OK, { telemetry: true })).toBe(0)
    const records = fs
      .readFileSync(telemetryFile())
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line) as unknown)
    expect(records).toMatchObject([
      { type: 'step', step: 'implement', host: 'pair-run', engine: 'claude', status: 'ok' },
      { type: 'step', step: 'review', host: 'pair-run', engine: 'claude', status: 'ok' },
      { type: 'run', run: 'quick-627', workflow: 'quick', card: '627', status: 'done', steps: 2 },
    ])
  })

  it('records the usage the engine stream reports, as measured (AC-1, AC-3)', async () => {
    // Claude's usage: fresh input is `input_tokens` plus the tokens written to the cache.
    const usage = {
      input_tokens: 100,
      cache_creation_input_tokens: 20,
      cache_read_input_tokens: 1000,
      output_tokens: 10,
    }
    const runIteration: WorkflowHostDependencies['runIteration'] = async input => {
      const result = skillOf(input.promptText) === 'pair-process-review' ? REVIEWED : IMPLEMENTED
      input.onEvent?.({ type: 'result', subtype: 'success', result, usage })
      return { outcome: 'success', detail: 'terminal event: success' }
    }
    expect(await run(['quick'], OK, { telemetry: true }, { runIteration })).toBe(0)
    const [implement] = fs
      .readFileSync(telemetryFile())
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line) as { tokens: unknown })
    expect(implement?.tokens).toEqual({
      read: { value: 120, source: 'measured' },
      cached: { value: 1000, source: 'measured' },
      written: { value: 10, source: 'measured' },
    })
  })

  // The run is named after its directory, whatever the platform (darwin, linux) reports.
  it.each(['darwin', 'linux'] as const)(
    'names the run after its directory on platform %s',
    async platform => {
      const real = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
      Object.defineProperty(process, 'platform', { ...real, value: platform })
      try {
        expect(await run(['quick'], OK, { telemetry: true, runId: 'second' })).toBe(0)
      } finally {
        Object.defineProperty(process, 'platform', real)
      }
      const [first] = fs.readFileSync(runLedger('second')).split('\n')
      expect(JSON.parse(first as string)).toMatchObject({ run: 'second', card: '627' })
    },
  )

  it.each([
    ['no flag', {}],
    ['--no-telemetry', { telemetry: false }],
  ])('writes no file with %s', async (_name, options) => {
    expect(await run(['quick'], OK, options)).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
    expect(fs.existsSync(telemetryFile())).toBe(false)
  })

  it('goes on when the file cannot be written, and says so once', async () => {
    const writeFile = fs.writeFile.bind(fs)
    vi.spyOn(fs, 'writeFile').mockImplementation(async (path, content) => {
      if (path.endsWith('.jsonl.tmp')) throw new Error('telemetry write refused')
      await writeFile(path, content)
    })
    expect(await run(['quick'], OK, { telemetry: true })).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
    expect(lines.filter(line => line.includes('telemetry was not written'))).toHaveLength(1)
  })

  it('#797 AC2: adopts a legacy ledger only when its run lock is available', async () => {
    const parked = () => fenced({ status: 'needs-decision', summary: 'waiting for a decision' })
    await run(['quick'], { ...OK, 'pair-process-review': parked }, { telemetry: true })
    await run(['quick'], OK, { telemetry: true })
    const file = telemetryFile()
    const current = fs.readFileSync(file)
    const legacy = current.replace('"status":"needs-decision"', '"status":"needs-human"')
    expect(legacy).not.toBe(current)
    const source = join(runDir(), 'telemetry.jsonl')
    fs.writeFileSync(source, legacy)
    await fs.unlink(file)
    const stateFile = join(runDir(), 'state.json')
    const state = fs.readFileSync(stateFile)
    const readCard = vi.fn(async () => 'closed' as const)
    launched.length = 0

    vi.mocked(acquireRunLock).mockReturnValueOnce({ kind: 'run-locked' })
    expect(await run(['quick'], OK, { telemetry: true }, { readCard })).toBe(0)
    expect(fs.existsSync(file)).toBe(false)

    release.mockClear()
    vi.mocked(acquireRunLock).mockClear()
    const rename = vi.spyOn(fs, 'rename')
    expect(await run(['quick'], OK, { telemetry: true }, { readCard })).toBe(0)
    expect(rename).toHaveBeenCalledWith(`${file}.tmp`, file)
    expect(vi.mocked(acquireRunLock)).toHaveBeenCalledExactlyOnceWith(runDir())
    expect(vi.mocked(acquireRunLock)).toHaveBeenCalledBefore(rename)
    expect(rename).toHaveBeenCalledBefore(release)
    expect(fs.readFileSync(file)).toBe(legacy)
    expect(fs.readFileSync(source)).toBe(legacy)
    expect(fs.readFileSync(stateFile)).toBe(state)
    expect(readCard).not.toHaveBeenCalled()
    expect(launched).toHaveLength(0)
  })

  it('#728 AC-3 F3: resumes with unwritable legacy telemetry and warns once', async () => {
    const parked = () => fenced({ status: 'needs-decision', summary: 'waiting for a decision' })
    const options = { telemetry: true }
    expect(await run(['quick'], { ...OK, 'pair-process-review': parked }, options)).toBe(0)
    const file = telemetryFile()
    const current = fs.readFileSync(file)
    const legacy = current.replace('"status":"needs-decision"', '"status":"needs-human"')
    const source = join(runDir(), 'telemetry.jsonl')
    fs.writeFileSync(source, legacy)
    await fs.unlink(file)
    const writeFile = fs.writeFile.bind(fs)
    const deny = vi.spyOn(fs, 'writeFile').mockImplementation(async (path, content) => {
      if (path === `${file}.tmp`) throw new Error('EACCES: telemetry replacement')
      await writeFile(path, content)
    })

    expect(await run(['quick'], OK, options)).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
    expect(lines.filter(line => line.includes('EACCES: telemetry replacement'))).toHaveLength(1)
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.readFileSync(source)).toBe(legacy)

    deny.mockRestore()
    expect(await run(['quick'], OK, options, { readCard: async () => 'closed' })).toBe(0)
    expect(fs.readFileSync(file)).toBe(legacy)
  })
})

// #752 AC2, AC3, AC5, AC7: exercise the shipped delivery through the CLI host.
describe('delivery alignment host contract (#752)', () => {
  const nextHead = 'b'.repeat(40)
  const baseSha = 'c'.repeat(40)
  const ref = 'refs/heads/feature/US-627-x'
  const baseRef = 'refs/heads/main'

  const setup = (envelope: Record<string, unknown>, publish = false, finalHead = nextHead) => {
    // these host contracts drive alignment and merge, not classification
    const definition = (deliveryDefinition as string)
      .replace(/^ {6}classify:\n(?: {8}.*\n)+/m, '')
      .replace(/^ {2}final-classify:\n(?: {4}.*\n)+/m, '')
    write('.pair/adoption/tech/workflows/delivery.yaml', definition)
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Host bridge')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    write('.claude/skills/pair-capability-align-pr/SKILL.md', '# Align')
    write(
      '.pair/adoption/tech/way-of-working.md',
      `### Custom Gate Registry

| Order | Key | Gate | Command | Scope Key | Target | Required | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | adopted | PR gate | \`check-pr\` | quality | pr | Yes | Project gate |
`,
    )
    let head = HEAD
    let base = baseSha
    const calls: { action: string; data: Record<string, unknown> }[] = []
    hostProcess.mockImplementation(async (bin, args) => {
      if (bin === 'sh') return success()
      if (bin === 'git') return success(args[0] === 'status' ? '' : head)
      if (args[1] === 'workflow-cards')
        return success(
          JSON.stringify({
            cards: [
              {
                id: '627',
                title: 'Align a stale PR',
                body: '',
                labels: [],
                boardState: 'Ready',
                closed: false,
              },
            ],
          }),
        )

      const [, action, , raw] = args
      const data = JSON.parse(raw ?? '{}') as Record<string, unknown>
      calls.push({ action: String(action), data })
      const result: Record<string, unknown> = {
        head,
        ci: 'green',
        'base-update': head === finalHead ? 'current' : 'required',
        'approval-target': { pr: 12, head },
        'approval-notice': {},
        'approval-answers': data['flag']
          ? [{ ...(data['flag'] as object), login: 'maintainer', channel: 'flag' }]
          : [],
        merge: { status: 'ok', summary: 'merged', merged: true, mergeCommit: head },
        'pr-alignment': {
          pr: 12,
          ref,
          expectedHead: head,
          baseRef,
          baseSha: base,
          remote: 'origin',
        },
      }
      return success(JSON.stringify(result[String(action)] ?? {}))
    })
    const skills = {
      ...OK,
      'pair-process-review': () => REVIEWED.replaceAll(HEAD, head),
      'pair-capability-align-pr': () => {
        if (publish) head = nextHead
        return fenced(envelope)
      },
    }
    return {
      calls,
      skills,
      setHead: (value: string) => {
        head = value
      },
      setBase: (value: string) => {
        base = value
      },
    }
  }

  describe('#924 AC2–6 — delivery with conflict resolution', () => {
    const paths = ['src/one.ts', 'src/two words.ts']
    const conflict = (files: string[]) => ({
      status: 'failed',
      summary: 'Conflict',
      result: 'conflict',
      handoff: JSON.stringify({ status: 'conflict', paths: files }),
    })
    const resolved = (files: string[], base = baseSha) =>
      fenced({
        status: 'ok',
        summary: 'Resolved',
        result: 'updated',
        handoff: JSON.stringify({
          status: 'updated',
          oldHead: HEAD,
          newHead: nextHead,
          baseSha: base,
          paths: files,
        }),
      })

    function optedIn(finalHead = nextHead) {
      const fixture = setup(conflict(paths), false, finalHead)
      const file = '.pair/adoption/tech/workflows/delivery.yaml'
      write('.claude/skills/pair-capability-resolve-conflicts/SKILL.md', '# Resolve')
      write(
        file,
        fs.readFileSync(join(project, file)).replace(
          '  approval:',
          `  resolve:
    kind: generic
    skill: pair-capability-resolve-conflicts
    when: { output: align.result, is: [conflict] }
    return: { step: review-rounds, max: 1, on-max: escalate }
    escalate: { failed: stop, blocked: stop, needs-decision: stop }
  approval:`,
        ),
      )
      return {
        ...fixture,
        comments: () =>
          fixture.calls
            .filter(call => call.action === 'comment-on-card')
            .map(call => call.data['body'])
            .join('\n'),
      }
    }

    it('passes multi-file conflicts as facts and rechecks before approval (#924 R1 AC1/3)', async () => {
      const { skills, calls, setHead, comments } = optedIn()
      const files = ['launch', 'record', 'review', 'settle'].map(
        name => `packages/workflows/src/engine/${name}.integration.test.ts`,
      )
      const agents = {
        ...skills,
        'pair-capability-align-pr': () => fenced(conflict(files)),
        'pair-capability-resolve-conflicts': () => {
          setHead(nextHead)
          return resolved(files)
        },
      }
      write(
        '.pair/adoption/tech/configurations/slow.yaml',
        'version: 1\nname: slow\ndefaults: { engine: claude }\nhost-command-timeout-seconds: 90\n',
      )
      const options = { verbose: true, config: 'slow' }
      expect(await run(['delivery'], agents, options), lines.join('\n')).toBe(0)
      // #924 R9 — both alignment reads keep the configured host limit.
      for (const action of ['pr-alignment', 'approval-target'])
        expect(hostProcess.mock.calls.find(([, args]) => args[1] === action)?.[3]).toMatchObject({
          timeout: 90_000,
        })
      const resolver = launched.find(
        item => skillOf(item.promptText) === 'pair-capability-resolve-conflicts',
      )
      expect(resolver?.promptText).not.toContain('Previous step handoff:')
      for (const fact of [HEAD, ref, baseSha, baseRef, ...files])
        expect(resolver?.promptText).toContain(fact)
      expect(
        launched
          .filter(item => skillOf(item.promptText) === 'pair-process-review')
          .map(item => item.promptText),
      ).toEqual([expect.stringContaining(HEAD), expect.stringContaining(nextHead)])
      expect(
        calls.filter(call => call.action === 'ci').map(call => call.data['expectedHead']),
      ).toEqual([HEAD, nextHead])
      expect(states('delivery-627')).toMatchObject({ approval: 'needs-decision', merge: 'pending' })
      for (const evidence of [lines.join('\n'), comments()]) {
        expect(evidence).toMatch(/conflict/i)
        expect(evidence).toMatch(/resolv/i)
        expect(evidence).toMatch(/review/i)
        for (const path of files) expect(evidence).toContain(path)
      }
      expect(await run(['delivery'], agents, { approve: '627' })).toBe(0)
      expect(calls.find(call => call.action === 'merge')?.data).toMatchObject({
        pr: 12,
        head: nextHead,
      })
    })

    it('parks before approval when the helper blocks a lockfile', async () => {
      const { skills } = optedIn()
      const lockfile = ['pnpm-lock.yaml']
      const exit = await run(['delivery'], {
        ...skills,
        'pair-capability-align-pr': () => fenced(conflict(lockfile)),
        'pair-capability-resolve-conflicts': () =>
          fenced({
            status: 'blocked',
            summary: 'Blocked pnpm-lock.yaml',
            result: 'blocked',
            reason: 'excluded-path',
            handoff: JSON.stringify({ status: 'blocked', paths: lockfile }),
          }),
      })
      expect(exit).toBe(0)
      expect(states('delivery-627')).toMatchObject({
        resolve: 'blocked',
        approval: 'pending',
        merge: 'pending',
      })
    })

    it('parks with the remaining paths when the configured attempt is spent', async () => {
      const { skills, setHead, comments } = optedIn('d'.repeat(40))
      let attempts = 0
      const remaining = 'src/remaining.ts'
      await run(['delivery'], {
        ...skills,
        'pair-capability-align-pr': () => fenced(conflict(attempts ? [remaining] : paths)),
        'pair-capability-resolve-conflicts': () => {
          attempts++
          setHead(nextHead)
          return resolved(paths)
        },
      })
      expect(attempts).toBe(1)
      expect(states('delivery-627')).toMatchObject({
        resolve: 'blocked',
        approval: 'pending',
        merge: 'pending',
      })
      expect(comments()).toContain(remaining)
    })

    it('names the paths on the card when the last attempt times out (#924 R6 AC4)', async () => {
      const { skills, comments } = optedIn()
      await run(['delivery'], { ...skills, 'pair-capability-resolve-conflicts': () => undefined })
      expect(states('delivery-627')).toMatchObject({ resolve: 'blocked', approval: 'pending' })
      for (const path of paths) expect(comments()).toContain(path)
    })

    describe('with another skill installed for the resolver (#924 R7 AC1/2/5)', () => {
      const configured = () => {
        write('.claude/skills/team-resolver/SKILL.md', '# Resolve')
        write(
          '.pair/adoption/tech/configurations/team.yaml',
          'version: 1\nname: team\ndefaults: { engine: claude }\nsteps: { resolve: { skill: team-resolver } }\n',
        )
        return { config: 'team' }
      }
      const reviews = () =>
        launched.filter(item => skillOf(item.promptText) === 'pair-process-review')

      it('refuses an unpublished head', async () => {
        const { skills } = optedIn()
        const agents = { ...skills, 'team-resolver': () => resolved(paths) }
        await run(['delivery'], agents, configured())
        expect(states('delivery-627')).toMatchObject({ resolve: 'failed', approval: 'pending' })
        expect(reviews()).toHaveLength(1)
      })

      it('passes the observed facts and reviews the published head', async () => {
        const { skills, setHead } = optedIn()
        const agents = {
          ...skills,
          'team-resolver': () => {
            setHead(nextHead)
            return resolved(paths)
          },
        }
        await run(['delivery'], agents, configured())
        const resolver = launched.find(item => skillOf(item.promptText) === 'team-resolver')
        expect(resolver?.promptText).toContain('Authoritative alignment inputs:')
        expect(reviews()).toHaveLength(2)
      })
    })

    it.each(['moved base', 'unlisted paths', 'unpublished head'])(
      'refuses a resolution with %s',
      async reason => {
        const { skills, setHead, setBase } = optedIn()
        const base = reason === 'moved base' ? 'f'.repeat(40) : baseSha
        await run(['delivery'], {
          ...skills,
          'pair-capability-align-pr': () => {
            setBase(base)
            return fenced(conflict(paths))
          },
          'pair-capability-resolve-conflicts': () => {
            if (reason !== 'unpublished head') setHead(nextHead)
            return resolved(reason === 'unlisted paths' ? ['unlisted.ts'] : paths, base)
          },
        })
        expect(states('delivery-627')).toMatchObject({ resolve: 'failed', approval: 'pending' })
        expect(
          launched.filter(item => skillOf(item.promptText) === 'pair-process-review'),
        ).toHaveLength(1)
      },
    )
  })

  it('passes authoritative refs and SHAs to alignment and revalidates the published head before merge', async () => {
    const { skills, calls } = setup(
      {
        status: 'ok',
        summary: 'published',
        result: 'updated',
        handoff: JSON.stringify({ status: 'updated', oldHead: HEAD, newHead: nextHead, baseSha }),
      },
      true,
    )
    expect(await run(['delivery'], skills), lines.join('\n')).toBe(0)
    const align = launched.find(item => skillOf(item.promptText) === 'pair-capability-align-pr')!
    const reviews = launched.filter(item => skillOf(item.promptText) === 'pair-process-review')
    expect(reviews.map(item => item.promptText)).toEqual([
      expect.stringContaining(HEAD),
      expect.stringContaining(nextHead),
    ])
    expect(
      calls.filter(call => call.action === 'ci').map(call => call.data['expectedHead']),
    ).toEqual([HEAD, nextHead])
    expect(await run(['delivery'], skills, { approve: '627' })).toBe(0)
    expect(calls.find(call => call.action === 'merge')?.data).toMatchObject({
      pr: 12,
      head: nextHead,
    })
    for (const fact of [ref, HEAD, baseRef, baseSha]) expect(align.promptText).toContain(fact)
  })

  it('keeps fix and alignment allowances across head changes and resume', async () => {
    const fixes = ['1', '2', 'd'].map(char => char.repeat(40))
    const aligned = 'e'.repeat(40)
    const final = 'f'.repeat(40)
    const { calls, skills, setHead } = setup({}, false, final)
    let current = HEAD
    let reviews = 0
    let alignments = 0
    let fixCount = 0
    const scripted = {
      ...skills,
      'pair-process-review': () => {
        reviews++
        if (reviews <= 3)
          return fenced({
            status: 'failed',
            summary: 'Fix needed',
            reason: 'blocking-findings',
            verdict: 'changes-requested',
            reportPath: '.pair/working/reviews/report.md',
            reviewedHead: current,
            findings: [
              { id: 'F1', severity: 'Major', title: 'Regression', blocking: true, origin: 'new' },
            ],
          })
        return REVIEWED.replaceAll(HEAD, current)
      },
      'pair-process-fix': () => {
        current = fixes[fixCount++]!
        setHead(current)
        return fenced({ status: 'ok', summary: 'Fixed', head: current, resolutions: [] })
      },
      'pair-capability-align-pr': () => {
        const oldHead = current
        current = ++alignments === 1 ? aligned : final
        setHead(current)
        return fenced({
          status: 'ok',
          summary: 'Published',
          result: 'updated',
          handoff: JSON.stringify({ status: 'updated', oldHead, newHead: current, baseSha }),
        })
      },
    }
    expect(await run(['delivery'], scripted), lines.join('\n')).toBe(0)
    expect(alignments).toBe(2)
    expect(launched.filter(item => skillOf(item.promptText) === 'pair-process-fix')).toHaveLength(3)
    expect(
      launched
        .filter(item => skillOf(item.promptText) === 'pair-process-review')
        .map(item => item.promptText),
    ).toEqual([HEAD, ...fixes, aligned, final].map(head => expect.stringContaining(head)))
    expect(
      calls.filter(call => call.action === 'ci').map(call => call.data['expectedHead']),
    ).toEqual([fixes[2], aligned, final])
    expect(await run(['delivery'], scripted, { approve: '627' })).toBe(0)
    expect(calls.find(call => call.action === 'merge')?.data).toMatchObject({ pr: 12, head: final })
    expect(alignments).toBe(2)
  })

  it.each([
    ['malformed', { status: 'ok', summary: 'bad', result: 'updated', handoff: '{' }],
    [
      'contradictory status',
      {
        status: 'ok',
        summary: 'bad',
        result: 'updated',
        handoff: JSON.stringify({ status: 'unchanged', oldHead: HEAD, newHead: nextHead, baseSha }),
      },
    ],
    [
      'missing base SHA',
      {
        status: 'ok',
        summary: 'bad',
        result: 'updated',
        handoff: JSON.stringify({ status: 'updated', oldHead: HEAD, newHead: nextHead }),
      },
    ],
    [
      'wrong unchanged head',
      {
        status: 'ok',
        summary: 'bad',
        result: 'unchanged',
        handoff: JSON.stringify({ status: 'unchanged', head: nextHead }),
      },
    ],
  ])('stops before approval for %s alignment', async (_name, envelope) => {
    const { skills, calls } = setup(envelope)
    await run(['delivery'], skills)
    expect(
      JSON.parse(fs.readFileSync(join(runDir('delivery-627'), 'steps/align/result.json'))).reason,
    ).toBe('invalid-result')
    expect(calls.map(call => call.action)).not.toContain('approval-target')
    expect(calls.map(call => call.action)).not.toContain('merge')
  })
})

describe('#830 resume interrupted runs', () => {
  const card = (id: string, status: string) => ({
    id,
    title: id,
    body: '',
    labels: [],
    assignees: [],
    status,
    boardState: status,
    closed: false,
    prerequisites: [],
  })

  async function stalledBatch(reason: 'no-result' | 'needs-decision') {
    write(
      '.pair/adoption/tech/workflows/delivery.yaml',
      'version: 1\nname: delivery\nselect: { filter: { status: [Ready] } }\nsteps:\n  implement: { kind: implement }\n',
    )
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    hostProcess.mockImplementation(async () => success('{}'))
    const stopped =
      reason === 'no-result'
        ? () => undefined
        : () => fenced({ status: 'needs-decision', summary: 'which?' })
    let cards: Record<string, string> = { '1': 'Ready', '2': 'Ready', '3': 'Ready', '4': 'Ready' }
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: Object.entries(cards).map(([id, status]) => card(id, status)),
    })
    for (const id of ['1', '2', '4'])
      await handleRunCommand(
        parseRunCommand({ cwd: project, card: id }, ['delivery']),
        fs,
        deps({ ...OK, 'pair-process-implement': stopped }, { readSelection }),
      )
    cards = { '1': 'Draft', '2': 'Review', '3': 'Ready', '4': 'In Progress' }
    return readSelection
  }

  it('AC1 AC2 AC5 resumes unfinished runs outside the filter, Review before In Progress before Draft, then new cards', async () => {
    const readSelection = await stalledBatch('no-result')
    const order: string[] = []
    await handleRunCommand(
      parseRunCommand({ cwd: project, root: '1' }, ['delivery']),
      fs,
      deps(
        {
          ...OK,
          'pair-process-implement': input => (order.push(input.cwd.split('/').pop()!), IMPLEMENTED),
        },
        { readSelection, clock: fakeClock(60 * 60_000).clock },
      ),
    )
    for (const id of ['1', '2', '4']) expect(states(`delivery-${id}`)['implement']).toBe('ok')
    expect(states('delivery-3')['implement']).toBe('ok')
    expect(order).toEqual(['2', '4', '1', '3'])
  })

  /** `ahead` ms from real time; sleeping moves it, unless the wait is interrupted. */
  function fakeClock(ahead = 0, interrupt = false) {
    const slept: number[] = []
    const clock = {
      now: () => Date.now() + ahead,
      sleep: async (ms: number) => {
        slept.push(ms)
        if (interrupt) throw new Error('interrupted')
        ahead += ms
      },
    }
    return { clock, slept }
  }

  const stateOf = (id: string) =>
    JSON.parse(
      fs.readFileSync(join(project, `.pair/working/runs/delivery-${id}/state.json`)),
    ) as RunStateFile

  it('#918 AC2 AC5 another card starts during the wait, and an interrupted wait spends nothing', async () => {
    const readSelection = await stalledBatch('no-result')
    const order: string[] = []
    const skills = {
      ...OK,
      'pair-process-implement': (input: { cwd: string }) => (
        order.push(input.cwd.split('/').pop()!),
        IMPLEMENTED
      ),
    }
    const batch = () => parseRunCommand({ cwd: project, root: '1' }, ['delivery'])
    const { clock } = fakeClock(0, true)
    // The in-memory disk keeps no times: the cards stopped just now.
    const statSync = fs.statSync.bind(fs)
    const stoppedAt = Date.now()
    vi.spyOn(fs, 'statSync').mockImplementation(path => ({ ...statSync(path), mtimeMs: stoppedAt }))
    await expect(
      handleRunCommand(batch(), fs, deps(skills, { readSelection, clock })),
    ).rejects.toThrow('interrupted')
    expect(order).toEqual(['3'])
    expect(stateOf('2').autoResumes).toBeUndefined()
    expect(stateOf('2').steps['implement']?.waitingForRetry?.attempt).toBe(2)

    const later = fakeClock(60 * 60_000)
    await handleRunCommand(batch(), fs, deps(skills, { readSelection, clock: later.clock }))
    expect(later.slept).toEqual([])
    expect(stateOf('2').autoResumes).toEqual({ implement: 1 })
    expect(stateOf('2').steps['implement']?.state).toBe('ok')
  })

  it('918-R7-1 parks delayed retries and saves the batch summary at window end', async () => {
    const readStalledBatch = await stalledBatch('no-result')
    const readSelection: typeof readWorkflowCards = async (...args) => ({
      cards: (await readStalledBatch(...args)).cards.filter(({ id }) => id !== '3'),
    })
    const stoppedAt = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(stoppedAt)
    const statSync = fs.statSync.bind(fs)
    vi.spyOn(fs, 'statSync').mockImplementation(path => ({ ...statSync(path), mtimeMs: stoppedAt }))
    const { clock, slept } = fakeClock()
    const config = parseRunCommand({ cwd: project, root: '1', maxDuration: '1s' }, ['delivery'])

    expect(await handleRunCommand(config, fs, deps(OK, { readSelection, clock }))).toBe(0)
    expect(slept).toEqual([1000])
    const runs = join(project, '.pair/working/runs')
    const dir = fs.readdirSync(runs).find(entry => entry.name.startsWith('delivery-selection-'))
    const summary = JSON.parse(fs.readFileSync(join(runs, dir!.name, 'summary.json')))
    expect(summary).toMatchObject({
      totals: { parked: 3 },
      limits: { elapsedMs: 1000, windowMs: 1000 },
    })
    expect(summary.cards).toEqual(
      expect.arrayContaining(
        ['1', '2', '4'].map(id => ({
          id,
          outcome: 'parked',
          limit: 'window-end',
          reason: 'window end',
        })),
      ),
    )
    expect(stateOf('2').autoResumes).toBeUndefined()
  })

  it('AC3 --no-resume leaves unfinished runs alone', async () => {
    const readSelection = await stalledBatch('no-result')
    await handleRunCommand(
      parseRunCommand({ cwd: project, root: '1', resume: false }, ['delivery']),
      fs,
      deps(OK, { readSelection }),
    )
    expect(states('delivery-2')['implement']).not.toBe('ok')
    expect(states('delivery-3')['implement']).toBe('ok')
  })

  it('AC7 a needs-decision stop stays stopped', async () => {
    const readSelection = await stalledBatch('needs-decision')
    await handleRunCommand(
      parseRunCommand({ cwd: project, root: '1' }, ['delivery']),
      fs,
      deps(OK, { readSelection }),
    )
    expect(states('delivery-2')['implement']).toBe('needs-decision')
  })
})
