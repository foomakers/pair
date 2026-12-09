import { fileSystemService, InMemoryFileSystemService } from '@pair/content-ops'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { locateProviderMap } from './workflow-source'

const MAP_DIR = '.pair/adoption/tech/capability-providers'
const MAIN = '/project'
const HUB = '/distribution/node_modules/@pair/knowledge-hub'
const ADOPTED = join(MAIN, MAP_DIR, 'team-review.yaml')
const SHIPPED = join(HUB, 'dataset', MAP_DIR, 'team-review.yaml')
const SHIPPED_MAP = `bindings:
  review.assess-coupling: { entryPoint: shipped-coupling }
  review.assess-cost: { entryPoint: shipped-cost }
`

const filesystem = (files: Record<string, string>) =>
  new InMemoryFileSystemService(
    { [join(HUB, 'package.json')]: '{}', ...files },
    '/distribution',
    MAIN,
  )

function providerError(action: () => unknown): Error {
  try {
    action()
  } catch (error) {
    if (error instanceof Error) return error
    throw error
  }
  throw new Error('Expected the provider map to be refused')
}

describe('named provider map source (#811 T-1, AC-2 and AC-5)', () => {
  it('uses the project file and keeps only its explicit bindings on a name collision', () => {
    const fs = filesystem({
      [ADOPTED]: 'bindings: { review.assess-coupling: { entryPoint: team-coupling } }',
      [SHIPPED]: SHIPPED_MAP,
    })
    const provider = locateProviderMap(fs, MAIN, 'team-review')

    expect(provider).toMatchObject({
      name: 'team-review',
      file: ADOPTED,
    })
    expect(provider.bindings).toEqual({
      'review.assess-coupling': { entryPoint: 'team-coupling' },
    })
  })

  it('uses the shipped definition when the project has no file of that name', () => {
    const fs = filesystem({ [SHIPPED]: SHIPPED_MAP })

    expect(locateProviderMap(fs, MAIN, 'team-review')).toMatchObject({
      name: 'team-review',
      file: SHIPPED,
      bindings: {
        'review.assess-coupling': { entryPoint: 'shipped-coupling' },
        'review.assess-cost': { entryPoint: 'shipped-cost' },
      },
    })
  })

  it('ships the default map with the review slot inventory and its built-in identities', () => {
    const root = resolve(__dirname, '../../../../..')
    const fs = { ...fileSystemService, rootModuleDirectory: () => root }
    const provider = locateProviderMap(fs, MAIN, 'default')

    expect(provider.file).toBe(
      join(root, 'packages/knowledge-hub/dataset', MAP_DIR, 'default.yaml'),
    )
    expect(provider.bindings).toEqual({
      'review.classify': { entryPoint: 'pair-capability-classify' },
      'review.verify-quality': { entryPoint: 'pair-capability-verify-quality' },
      'review.record-decision': { entryPoint: 'pair-capability-record-decision' },
      'review.assess-security': { entryPoint: 'pair-capability-assess-security' },
      'review.assess-cost': { entryPoint: 'pair-capability-assess-cost' },
      'review.assess-coupling': { entryPoint: 'pair-capability-assess-coupling' },
      'review.verify-adoption': { entryPoint: 'pair-capability-verify-adoption' },
      'review.assess-stack': { entryPoint: 'pair-capability-assess-stack' },
      'review.verify-done': { entryPoint: 'pair-capability-verify-done' },
      'review.analyze-debt': { entryPoint: 'pair-capability-analyze-debt' },
      'review.execute-manual-tests': { entryPoint: 'pair-capability-execute-manual-tests' },
    })
  })

  it('diagnoses a missing map by name and tells the operator where to add it', () => {
    const fs = filesystem({ [SHIPPED]: SHIPPED_MAP })
    const { message } = providerError(() => locateProviderMap(fs, MAIN, 'missing-review'))

    expect(message).toContain(join(MAIN, MAP_DIR, 'missing-review.yaml'))
    expect(message).toMatch(/not[- ]found|missing|no such/i)
    expect(message).toMatch(/\b(add|create|select|choose)\b/i)
  })

  it.each([
    [
      'malformed binding',
      'bindings: { review.assess-coupling: team-coupling }',
      /invalid|malformed|expected|must (be|contain)/i,
    ],
    [
      'duplicate slot',
      `bindings:
  review.assess-coupling: { entryPoint: team-coupling }
  review.assess-coupling: { entryPoint: other-coupling }
`,
      /duplicate|unique/i,
    ],
  ])('refuses a %s in the winning file even if the shipped file is valid', (_case, text, cause) => {
    const fs = filesystem({ [ADOPTED]: text, [SHIPPED]: SHIPPED_MAP })
    const { message } = providerError(() => locateProviderMap(fs, MAIN, 'team-review'))

    expect(message).toContain(ADOPTED)
    expect(message).toContain('review.assess-coupling')
    expect(message).toMatch(cause)
    expect(message).toMatch(/\b(correct|fix|remove|repair|update|edit)\b/i)
  })
})
