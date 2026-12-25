import { InMemoryFileSystemService, MockHttpClientService } from '@pair/content-ops'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../../cli'

const project = '/tmp/factory-project'
const workflow = `version: 1
name: delivery
steps:
  build: { kind: gate, with: { checks: [ci-green] } }
  publish: { kind: gate, with: { checks: [ci-green] } }
`

async function validate(
  definition: string,
  name = 'demo',
  platform: 'linux' | 'darwin' = 'linux',
  options: readonly string[] = [],
) {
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
  const messages: string[] = []
  const capture = (...values: unknown[]) => void messages.push(values.join(' '))
  vi.spyOn(console, 'log').mockImplementation(capture)
  vi.spyOn(console, 'error').mockImplementation(capture)
  vi.spyOn(process, 'exit').mockImplementation(code => {
    process.exitCode = code ?? 0
    throw new Error('process.exit')
  })
  process.exitCode = undefined
  await runCli(['node', 'pair-cli', 'factory', 'validate', name, ...options], {
    fs,
    httpClient: new MockHttpClientService(),
  }).catch((error: unknown) => {
    if (!(error instanceof Error) || error.message !== 'process.exit') throw error
  })
  return { output: messages.join('\n'), code: process.exitCode ?? 0 }
}

const valid = 'lines:\n  shipping:\n    workflow: delivery\n    on: schedule\n'

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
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
    'finds the adopted factory from a nested directory on %s',
    async platform => {
      const { output, code } = await validate(valid, 'demo', platform)
      expect(code).toBe(0)
      expect(output).toContain(`${project}/.pair/adoption/tech/factories/demo.yaml`)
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
