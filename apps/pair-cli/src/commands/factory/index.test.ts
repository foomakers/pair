import { InMemoryFileSystemService, MockHttpClientService } from '@pair/content-ops'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../../cli'

const project = '/tmp/factory-project'
const workflow =
  'version: 1\nname: delivery\nsteps:\n  build: { kind: gate, with: { checks: [ci-green] } }\n'

async function validate(definition: string, name = 'demo', platform: 'linux' | 'darwin' = 'linux') {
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
  await runCli(['node', 'pair-cli', 'factory', 'validate', name], {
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
