import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'
import { InMemoryFileSystemService, MockHttpClientService } from '@pair/content-ops'
import {
  factoryLineKey,
  measured,
  UNKNOWN_TOKENS,
  type FactoryStepRange,
  type StepTelemetry,
} from '@pair/workflows'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../../cli'
import * as hostProcess from '../run/host-process'
import * as checkout from '../run/main-checkout'

const project = '/tmp/factory-project'
const workflow = `version: 1
name: delivery
steps:
  build: { kind: gate, with: { checks: [ci-green] } }
  publish: { kind: gate, with: { checks: [ci-green] } }
`

function factoryFiles(definition: string, platform: 'linux' | 'darwin' = 'linux') {
  const physicalProject = platform === 'darwin' ? `/private${project}` : project
  const fs = new InMemoryFileSystemService(
    {
      [`${physicalProject}/.git`]: '',
      [`${physicalProject}/.pair/adoption/tech/factories/demo.yaml`]: definition,
      [`${physicalProject}/nested/demo.yaml`]: definition,
      [`${physicalProject}/.pair/adoption/tech/workflows/delivery.yaml`]: workflow,
    },
    '/distribution',
    `${project}/nested`,
  )
  if (platform === 'darwin') fs.symlinkSync('/private/tmp', '/tmp')
  return fs
}

async function runFactory(fs: InMemoryFileSystemService, args: readonly string[]) {
  const messages: string[] = []
  const capture = (...values: unknown[]) => void messages.push(values.join(' '))
  vi.spyOn(console, 'log').mockImplementation(capture)
  vi.spyOn(console, 'error').mockImplementation(capture)
  vi.spyOn(process, 'exit').mockImplementation(code => {
    process.exitCode = code ?? 0
    throw new Error('process.exit')
  })
  process.exitCode = undefined
  await runCli(['node', 'pair-cli', 'factory', ...args], {
    fs,
    httpClient: new MockHttpClientService(),
  }).catch((error: unknown) => {
    if (!(error instanceof Error) || error.message !== 'process.exit') throw error
  })
  return { output: messages.join('\n'), code: process.exitCode ?? 0 }
}

function validate(
  definition: string,
  name = 'demo',
  platform: 'linux' | 'darwin' = 'linux',
  options: readonly string[] = [],
) {
  return runFactory(factoryFiles(definition, platform), ['validate', name, ...options])
}

const valid = 'lines:\n  shipping:\n    workflow: delivery\n    on: schedule\n'

afterEach(() => {
  process.exitCode = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('factory status (#930)', () => {
  beforeEach(() => {
    vi.spyOn(childProcess, 'spawnSync').mockImplementation((command, args) => {
      expect([command, args]).toEqual(['crontab', ['-l']])
      const empty = Buffer.alloc(0)
      return {
        pid: 1,
        status: 0,
        signal: null,
        stdout: empty,
        stderr: empty,
        output: [null, empty, empty],
      }
    })
    syncBuiltinESMExports()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    syncBuiltinESMExports()
  })

  const definition = `lines:
  shipping:
    workflow: delivery
    on: schedule
    cron: '30 6 * * *'
    timezone: America/Los_Angeles
    limits: { parallel: 2, duration-minutes: 30, token-budget: 4000 }
  triage: { workflow: delivery, on: manual }
`
  const range = (from: number, to: number): FactoryStepRange => ({
    card: '42',
    ledger: 'delivery-42--instance.jsonl',
    from,
    to,
  })
  const started = (
    day: string,
    result: 'ok' | 'failed',
    cardIds: readonly string[] = [],
    stepRanges?: readonly FactoryStepRange[],
  ) => ({
    startedAt: `2026-12-${day}T14:30:00.000Z`,
    endedAt: `2026-12-${day}T14:31:00.000Z`,
    trigger: 'scheduled',
    cardIds,
    result,
    stepRanges,
  })

  function step(overrides: Partial<StepTelemetry> = {}): StepTelemetry {
    return {
      schema: 2,
      type: 'step',
      run: 'delivery-42',
      workflow: 'delivery',
      card: '42',
      step: 'build',
      kind: 'gate',
      uses: '',
      host: 'pair-run',
      engine: 'pair',
      startedAt: '2026-12-29T14:30:10.000Z',
      durationMs: 2000,
      tokens: measured({ read: 11, cached: 2, written: 7 }),
      status: 'ok',
      attempt: 1,
      ...overrides,
    }
  }

  function statusFixture() {
    const fs = factoryFiles(definition)
    vi.spyOn(checkout, 'mainCheckoutOrCwd').mockReturnValue(project)
    fs.writeFileSync(`${project}/pair.config.json`, '{"working_path":"scratch"}')
    const record = (line: string, starts: readonly ReturnType<typeof started>[]) => {
      const key = factoryLineKey({
        file: `${project}/.pair/adoption/tech/factories/demo.yaml`,
        line,
      })
      fs.writeFileSync(
        `${project}/scratch/automation/factory/${key}.json`,
        JSON.stringify({ starts }),
      )
    }
    return { fs, record }
  }

  it('shows the next due time for a schedule that has never started (AC1)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-30T12:15:00.000Z'))
    const { fs } = statusFixture()

    const { output, code } = await runFactory(fs, ['status', '--json'])

    expect(code, output).toBe(0)
    expect(JSON.parse(output).lines).toContainEqual(
      expect.objectContaining({
        name: 'shipping',
        startRule: 'schedule',
        cron: '30 6 * * *',
        timezone: 'America/Los_Angeles',
        nextDue: '2026-12-30T14:30:00.000Z',
        starts: [],
        activeRun: null,
      }),
    )
  })

  it.each([
    { name: 'defaults to one start per line', flags: [], count: 1 },
    {
      name: 'shows three starts when requested and fewer when only one exists',
      flags: ['--starts', '3'],
      count: 3,
    },
  ])('$name (AC6)', async ({ flags, count }) => {
    const { fs, record } = statusFixture()
    record('shipping', [started('27', 'ok'), started('28', 'ok'), started('29', 'failed')])
    record('triage', [started('28', 'ok')])

    const { output, code } = await runFactory(fs, ['status', '--json', ...flags])

    expect(code, output).toBe(0)
    expect(JSON.parse(output).lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'shipping',
          starts: [
            expect.objectContaining({ startedAt: '2026-12-29T14:30:00.000Z', result: 'failed' }),
            expect.objectContaining({ startedAt: '2026-12-28T14:30:00.000Z', result: 'ok' }),
            expect.objectContaining({ startedAt: '2026-12-27T14:30:00.000Z', result: 'ok' }),
          ].slice(0, count),
        }),
        expect.objectContaining({
          name: 'triage',
          startRule: 'manual',
          nextDue: 'manual',
          starts: [
            expect.objectContaining({ startedAt: '2026-12-28T14:30:00.000Z', result: 'ok' }),
          ],
        }),
      ]),
    )
  })

  it.each([
    {
      name: 'measured zero',
      tokens: measured({ read: 0, cached: 0, written: 0 }),
      durationMs: 0,
      expected: { durationMs: 0, tokens: { value: 0, incomplete: false } },
    },
    {
      name: 'a known subtotal with an unknown component',
      tokens: {
        ...measured({ read: 11, cached: 2, written: 7 }),
        cached: UNKNOWN_TOKENS.cached,
        written: { source: 'estimated', value: 7 },
      } satisfies StepTelemetry['tokens'],
      durationMs: 2000,
      expected: { durationMs: 2000, tokens: { value: 18, incomplete: true } },
    },
    {
      name: 'all token counts unknown',
      tokens: UNKNOWN_TOKENS,
      durationMs: 2000,
      expected: { durationMs: 2000, tokens: { value: null, incomplete: true } },
    },
    {
      name: 'no telemetry',
      tokens: undefined,
      durationMs: undefined,
      expected: { durationMs: null, tokens: { value: null, incomplete: true } },
    },
    {
      name: 'a legacy start without attribution',
      tokens: measured({ read: 11, cached: 2, written: 7 }),
      durationMs: 2000,
      legacy: true,
      expected: { durationMs: null, tokens: { value: null, incomplete: true } },
    },
  ])('shows spend with $name (AC2, AC3)', async ({ tokens, durationMs, legacy, expected }) => {
    const { fs, record } = statusFixture()
    record('shipping', [started('29', 'ok', ['42'], legacy ? undefined : [range(0, 1)])])
    if (tokens !== undefined) {
      fs.writeFileSync(
        `${project}/scratch/telemetry/delivery-42--instance.jsonl`,
        JSON.stringify(step({ tokens, durationMs })) + '\n',
      )
    }

    const { output, code } = await runFactory(fs, ['status', '--json'])

    expect(code, output).toBe(0)
    expect(JSON.parse(output).lines[0].starts[0].spend).toStrictEqual(expected)
  })

  it('counts retained steps only within each start of a resumed card (AC2, AC6)', async () => {
    const { fs, record } = statusFixture()
    const first = started('28', 'ok', ['42'], [range(0, 3)])
    const latest = started('29', 'failed', ['42'], [range(3, 4)])
    record('shipping', [first, latest])
    const rows = [
      step({ startedAt: first.startedAt }),
      step({ step: 'publish', startedAt: '2026-12-28T14:30:59.500Z' }),
      step({ startedAt: '2026-12-28T14:31:01.000Z', attempt: 2 }),
      step({ attempt: 3, tokens: measured({ read: 8, cached: 1, written: 4 }) }),
      {
        schema: 2,
        type: 'run',
        run: 'delivery-42',
        workflow: 'delivery',
        card: '42',
        status: 'done',
        durationMs: 8000,
        steps: 4,
        tokens: measured({ read: 41, cached: 7, written: 25 }),
      },
    ]
    fs.writeFileSync(
      `${project}/scratch/telemetry/delivery/delivery-42--instance.jsonl`,
      rows.map(row => JSON.stringify({ ...row, telemetryDirectory: 'delivery' })).join('\n') +
        '\n{"type":"step",',
    )
    fs.writeFileSync(
      `${project}/scratch/telemetry/maintain-42--instance.jsonl`,
      JSON.stringify(step({ run: 'maintain-42', workflow: 'maintain' })) + '\n',
    )

    const { output, code } = await runFactory(fs, ['status', '--json', '--starts', '2'])

    expect(code, output).toBe(0)
    expect(JSON.parse(output).lines[0]).toMatchObject({
      name: 'shipping',
      limits: { parallel: 2, 'duration-minutes': 30, 'token-budget': 4000 },
      starts: [
        {
          startedAt: latest.startedAt,
          result: 'failed',
          spend: { durationMs: 2000, tokens: { value: 13, incomplete: false } },
        },
        {
          startedAt: first.startedAt,
          result: 'ok',
          spend: { durationMs: 4000, tokens: { value: 40, incomplete: false } },
        },
      ],
    })
  })
})

describe('factory validate (#920 AC1, AC2)', () => {
  it.each(['demo', './demo.yaml'])('prints the definition from %s', async name => {
    const { output, code } = await validate(valid, name)
    expect(code).toBe(0)
    for (const text of ['shipping', 'delivery', 'schedule', 'selection', 'limits', 'fleet']) {
      expect(output.toLowerCase()).toContain(text)
    }
  })

  it.each(['linux', 'darwin'] as const)(
    'finds the adopted schedule from a nested directory on %s (#932 AC1)',
    async platform => {
      const schedule = valid + "    cron: '0 1 * * *'\n    timezone: UTC\n"
      const { output, code } = await validate(schedule, 'demo', platform)
      expect(code).toBe(0)
      expect(output).toContain(`${project}/.pair/adoption/tech/factories/demo.yaml`)
      expect(output).toContain('Cron: 0 1 * * * (UTC)')
    },
  )

  it.each([
    [valid.replace('delivery', 'missing'), 3, 'missing'],
    [valid + '    steps:\n      missing: {}\n', 6, 'missing'],
    [valid + '    retry: 3\n', 5, 'retry'],
  ])('reports invalid input at its source line', async (definition, line, key) => {
    const { output, code } = await validate(definition)
    expect(code).toBe(1)
    expect(output).toMatch(new RegExp(`demo\\.yaml:${line}[^\\n]*${key}`))
  })
})

describe('factory tick skips an unreadable canonical line record (#928 AC6)', () => {
  it.each([{ platform: 'linux' }, { platform: 'darwin' }] as const)(
    'resolves a relative factory and its record on $platform',
    async ({ platform }) => {
      const fs = factoryFiles(valid + '    cron: "* * * * *"\n', platform)
      const directory = platform === 'darwin' ? `/private${project}` : project
      vi.spyOn(checkout, 'mainCheckoutOrCwd').mockReturnValue(directory)
      const file = `${directory}/nested/demo.yaml`
      const key = factoryLineKey({ file, line: 'shipping' })
      const record = `${directory}/scratch/automation/factory/${key}.json`
      fs.writeFileSync('/distribution/config.json', '{"asset_registries":{}}')
      fs.writeFileSync(`${directory}/pair.config.json`, '{"working_path":"scratch"}')
      fs.writeFileSync(record, '{ unreadable')

      const { output, code } = await runFactory(fs, ['tick', '--factory', './demo.yaml'])
      expect(code, output).toBe(1)
      expect(output).toContain('shipping: skipped (unreadable record)')
      expect(fs.readFileSync(record)).toBe('{ unreadable')
    },
  )
})

const fleetCases = [
  {
    name: 'step, line and factory precedence',
    definition: {
      fleet: 'factory-workers',
      lines: {
        shipping: {
          workflow: 'delivery',
          on: 'schedule',
          criteria: { status: ['Ready'] },
          maximum: 3,
          limits: { parallel: 2 },
          fleet: { pool: 'shipping', region: 'west' },
          steps: { publish: { fleet: { pool: 'release' } } },
        },
        triage: {
          workflow: 'delivery',
          on: 'manual',
          steps: { build: { fleet: 'triage-builders' } },
        },
      },
    },
    lines: {
      shipping: {
        workflow: 'delivery',
        on: 'schedule',
        selection: { criteria: { status: ['Ready'] }, maximum: 3 },
        limits: { parallel: 2 },
        fleet: { pool: 'shipping', region: 'west' },
        steps: {
          build: { fleet: { pool: 'shipping', region: 'west' } },
          publish: { fleet: { pool: 'release' } },
        },
      },
      triage: {
        workflow: 'delivery',
        on: 'manual',
        fleet: 'factory-workers',
        steps: {
          build: { fleet: 'triage-builders' },
          publish: { fleet: 'factory-workers' },
        },
      },
    },
  },
  {
    name: 'no fleet',
    definition: { lines: { shipping: { workflow: 'delivery', on: 'schedule' } } },
    lines: {
      shipping: {
        workflow: 'delivery',
        on: 'schedule',
        fleet: null,
        steps: { build: { fleet: null }, publish: { fleet: null } },
      },
    },
  },
]

describe('factory validate (#920 AC3)', () => {
  it.each(fleetCases)('shows resolved fleets for $name', async ({ definition, lines }) => {
    const { output, code } = await validate(JSON.stringify(definition))
    expect(code, output).toBe(0)
    const blocks = output.split(/^ {2}(?=\w+:$)/m)
    for (const [name, { fleet, steps }] of Object.entries(lines)) {
      const block = blocks.find(text => text.startsWith(`${name}:\n`))?.split('\n')
      expect(block, output).toContain(
        `    Fleet: ${fleet === null ? 'none' : JSON.stringify(fleet)}`,
      )
      const assignments = Object.entries<{ fleet: string | Record<string, string> | null }>(steps)
      for (const [step, { fleet }] of assignments) {
        const value = fleet === null ? 'none' : JSON.stringify(fleet)
        expect(block, `${name}: ${step}`).toContain(`      ${step}: ${value}`)
      }
    }
  })
})

describe('factory validate --json (#920 AC6)', () => {
  it.each(fleetCases)(
    'returns the definition and the same fleets for $name',
    async ({ definition, lines }) => {
      const { output, code } = await validate(JSON.stringify(definition), 'demo', 'linux', [
        '--json',
      ])
      expect(code, output).toBe(0)
      const result = JSON.parse(output)
      expect(result.definition).toStrictEqual(definition)
      for (const [name, { fleet, steps, ...fields }] of Object.entries(lines)) {
        expect(result.lines[name]).toMatchObject(fields)
        expect(result.lines[name].fleet).toStrictEqual(fleet)
        expect(result.lines[name].steps).toStrictEqual(steps)
      }
    },
  )
})

const previewDefinition = `criteria: { initiative: ['666'] }
exclusions: { has: [retired] }
lines:
  shipping:
    workflow: delivery
    on: schedule
  triage:
    workflow: delivery
    on: manual
    criteria:
      and:
        - type: [bug]
        - not: { has: [parked] }
    order: [number]
    maximum: 1
`

const factsScript = `${project}/.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs`
const card = (id: string, title: string, fields: object = {}) => ({
  id,
  title,
  cardType: 'bug',
  labels: [],
  assignees: [],
  boardState: null,
  body: '',
  closed: false,
  ...fields,
})

function trackerCards(...cards: ReturnType<typeof card>[]) {
  return { status: 0, stdout: JSON.stringify({ cards }), stderr: '' }
}

async function preview(
  tracker: Awaited<ReturnType<typeof hostProcess.runHostProcess>>,
  name = 'demo',
) {
  vi.spyOn(checkout, 'mainCheckoutOrCwd').mockReturnValue(project)
  const fs = factoryFiles(previewDefinition)
  fs.writeFileSync(factsScript, '')
  const writes = [
    vi.spyOn(fs, 'mkdir'),
    vi.spyOn(fs, 'mkdirSync'),
    vi.spyOn(fs, 'writeFile'),
    vi.spyOn(fs, 'writeFileSync'),
  ]
  const host = vi.spyOn(hostProcess, 'runHostProcess').mockResolvedValue(tracker)
  const result = await runFactory(fs, ['preview', name, 'triage'])
  for (const write of writes) expect(write).not.toHaveBeenCalled()
  return { ...result, calls: host.mock.calls }
}

describe('factory preview (#920 AC5)', () => {
  it('shows the effective expression and explains mixed card results', async () => {
    const { output, code, calls } = await preview(
      trackerCards(
        card('52', 'Polish settings'),
        card('41', 'Restore navigation'),
        card('43', 'Draft support guide', { cardType: 'story' }),
        card('44', 'Recover labels', { factErrors: { labels: 'tracker denied access' } }),
        card('45', 'Remove old controls', { labels: ['retired'] }),
      ),
    )
    expect(code, output).toBe(0)
    const compact = output.replace(/\s/g, '')
    expect(compact).toContain('{"and":[{"type":["bug"]},{"not":{"has":["parked"]}}]}')
    expect(compact).toContain('{"has":["retired"]}')
    expect(output).toMatch(/\bselected\b[^\n]*\n[^\n]*\b41\b[^\n]*Restore navigation/i)
    expect(output).toContain('41 Restore navigation - matched selection')
    expect(output).toMatch(/\b52\b[^\n]*Polish settings[^\n]*maximum/i)
    expect(output).toMatch(/\b43\b[^\n]*Draft support guide[^\n]*criterion[^\n]*type/i)
    expect(output).toMatch(/\b44\b[^\n]*Recover labels[^\n]*unreadable[^\n]*tracker denied access/i)
    expect(output).toMatch(/\b45\b[^\n]*Remove old controls[^\n]*exclusion[^\n]*retired/i)
    expect(calls.map(([, args]) => args.slice(0, 3))).toEqual([[factsScript, 'workflow-cards', '']])
    expect(JSON.parse(calls[0]![1][3]!)).toMatchObject({ factoryFacts: ['type'] })
  })

  it('succeeds when a file preview has no matching cards', async () => {
    const { output, code } = await preview(
      trackerCards(card('43', 'Draft support guide', { cardType: 'story' })),
      './demo.yaml',
    )
    expect(code, output).toBe(0)
    expect(output).toMatch(/\bselected\b[^\n]*\b(?:0|none)\b|\bno (?:cards )?selected\b/i)
    expect(output).toMatch(/\b43\b[^\n]*Draft support guide[^\n]*criterion/i)
  })

  it('reports a tracker-wide failure and exits 1', async () => {
    const { output, code } = await preview({
      status: 1,
      stdout: '',
      stderr: 'tracker unavailable: cannot list cards',
    })
    expect(code).toBe(1)
    expect(output).toContain('tracker unavailable: cannot list cards')
  })
})

describe('factory run resolution (#927 AC1–AC3, AC5, AC7)', () => {
  const withLimits =
    valid + '    limits: { parallel: 2, duration-minutes: 30, token-budget: 4000 }\n'

  it.each([
    [valid, [], ['Parallel: 1 (default)', 'Max duration: none', 'Token budget: none']],
    [
      withLimits,
      [],
      ['Parallel: 2 (line)', 'Max duration: 30m (line)', 'Token budget: 4000 (line)'],
    ],
    [
      withLimits + '    fleet: remote\n',
      [
        '--parallel',
        '4',
        '--max-duration',
        '20m',
        '--token-budget',
        '9000',
        '--stop-at',
        '2099-01-01T07:00:00Z',
      ],
      [
        'Parallel: 4 (flag)',
        'Max duration: 20m (flag)',
        'Token budget: 9000 (flag)',
        'Stop at: 2099-01-01T07:00:00Z (flag)',
        'this machine',
      ],
    ],
  ])(
    'previews the resolved line and cards without writing',
    async (definition, flags, expected) => {
      vi.spyOn(checkout, 'mainCheckoutOrCwd').mockReturnValue(project)
      const fs = factoryFiles(definition)
      fs.writeFileSync(factsScript, '')
      vi.spyOn(hostProcess, 'runHostProcess').mockResolvedValue(trackerCards(card('52', 'Ship it')))
      const mkdir = vi.spyOn(fs, 'mkdirSync')
      const write = vi.spyOn(fs, 'writeFileSync')
      const { output, code } = await runFactory(fs, ['run', 'shipping', '--dry-run', ...flags])
      expect(code, output).toBe(0)
      for (const text of ['Workflow: delivery', '52 Ship it', ...expected]) {
        expect(output).toContain(text)
      }
      expect(mkdir).not.toHaveBeenCalled()
      expect(write).not.toHaveBeenCalled()
    },
  )

  it.each([
    [valid, 'unknown', 'Available lines: shipping'],
    [valid.replace('delivery', 'missing'), 'shipping', 'demo.yaml:3'],
  ])('explains why the named line cannot run', async (definition, line, expected) => {
    const { output, code } = await runFactory(factoryFiles(definition), [
      'run',
      line,
      '--factory',
      './demo.yaml',
    ])
    expect(code).toBe(1)
    expect(output).toContain(expected)
  })
})

describe('factory install interval (#929 AC1, AC2)', () => {
  it.each(['0', '60', '2.5', 'five'])('refuses %s, which cron cannot step', async interval => {
    await expect(
      runFactory(factoryFiles(valid), ['install', '--interval', interval]),
    ).rejects.toThrow('whole number of minutes from 1 to 59')
  })
})

describe('factory validate line sources (#931 AC1, AC4)', () => {
  const bundled = resolve(__dirname, '../../assets/factories/default.yaml')
  const shipped =
    'lines:\n  pr: { workflow: delivery, on: manual }\n  batch: { workflow: delivery, on: manual }\n'
  const withShipped = (projectFile?: string) => {
    const fs = factoryFiles(valid)
    fs.writeFileSync(bundled, shipped)
    if (projectFile !== undefined)
      fs.writeFileSync(`${project}/.pair/adoption/tech/factories/default.yaml`, projectFile)
    return fs
  }
  const sources = async (fs: InMemoryFileSystemService) => {
    const { output, code } = await runFactory(fs, ['validate', 'default', '--json'])
    expect(code, output).toBe(0)
    const { lines } = JSON.parse(output) as { lines: Record<string, { source: string }> }
    return Object.fromEntries(Object.entries(lines).map(([name, { source }]) => [name, source]))
  }

  it('resolves the bundled lines as shipped when no dataset is installed', async () => {
    expect(await sources(withShipped())).toEqual({ pr: 'shipped', batch: 'shipped' })
  })

  it('takes every line from the project file and drops the omitted shipped line', async () => {
    const own =
      'lines:\n  pr: { workflow: delivery, on: manual }\n  dark: { workflow: delivery, on: manual }\n'
    expect(await sources(withShipped(own))).toEqual({ pr: 'project', dark: 'project' })
  })

  it('names the project file when it has an unknown key', async () => {
    const { output, code } = await runFactory(withShipped(shipped + 'retry: 3\n'), [
      'validate',
      'default',
    ])
    expect(code).toBe(1)
    expect(output).toMatch(
      new RegExp(`${project}/\\.pair/adoption/tech/factories/default\\.yaml:4[^\\n]*retry`),
    )
  })
})
