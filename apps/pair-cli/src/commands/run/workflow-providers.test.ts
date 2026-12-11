import { InMemoryFileSystemService } from '@pair/content-ops'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import defaultProviders from '../../../../../packages/knowledge-hub/dataset/.pair/adoption/tech/capability-providers/default.yaml?raw'
import { ENGINES } from './engines'
import { resolveWorkflowReviewProviders } from './workflow-providers'

it.each([{ targets: ['.claude/skills/'] }, { targets: undefined }])(
  'uses the installed Pair alias with targets $targets (#811 AC-4, PR817-02)',
  ({ targets }) => {
    const cwd = '/card-worktree'
    const main = '/project'
    const hub = '/distribution/node_modules/@pair/knowledge-hub'
    const alias = 'team-assess-cost'
    const slot = 'review.assess-cost'
    const canonical = 'pair-capability-assess-cost'
    const mapPath = '.pair/adoption/tech/capability-providers'
    const fs = new InMemoryFileSystemService(
      {
        [join(hub, 'package.json')]: '{}',
        [join(hub, 'dataset', mapPath, 'default.yaml')]: defaultProviders,
        [join(main, mapPath, 'team.yaml')]: `bindings: { ${slot}: { entryPoint: ${canonical} } }`,
        [join(main, '.pair/.skill-name-map.json')]: JSON.stringify({
          version: 1,
          targets,
          skills: { 'assess-cost': alias },
        }),
        [join(cwd, '.claude/skills', alias, 'SKILL.md')]: `---\nname: ${alias}\n---\n`,
      },
      '/distribution',
      cwd,
    )

    const result = resolveWorkflowReviewProviders(
      fs,
      { main, cwd, project: { asset_registries: {} } },
      ENGINES.claude,
      { name: 'team' },
    )

    expect(result.bindings.find(binding => binding.slot === slot)).toEqual({
      slot,
      entryPoint: canonical,
      installedEntryPoint: alias,
      source: 'selected map',
    })
  },
)

describe('resolves map-relative prompts (#812 AC2, AC4)', () => {
  const main = '/tmp/project'
  const slot = 'review.assess-coupling'
  const entryPoint = 'fixture-coupling'
  const request = 'Select the reviewed diff.'
  const result = 'Map the assessment to the coupling contract.'

  function resolveWithPrompt(resultPrompt: string, platform: 'darwin' | 'linux') {
    const physicalMain = platform === 'darwin' ? '/private/tmp/project' : main
    const cwd = join(physicalMain, 'worktree')
    const moduleDirectory = '/distribution'
    const hub = join(moduleDirectory, 'node_modules/@pair/knowledge-hub')
    const directory = '.pair/adoption/tech/capability-providers'
    const map = join(physicalMain, directory, 'team.yaml')
    const installedSkill = join(cwd, '.claude/skills', entryPoint)
    const fs = new InMemoryFileSystemService(
      {
        [join(hub, 'package.json')]: '{}',
        [join(hub, 'dataset', directory, 'default.yaml')]: defaultProviders,
        [map]: JSON.stringify({
          version: 1,
          bindings: {
            [slot]: { entryPoint, requestPrompt: 'prompts/request-v1.md', resultPrompt },
          },
        }),
        [join(physicalMain, directory, 'prompts/request-v1.md')]: request,
        [join(physicalMain, directory, 'prompts/result-v1.md')]: result,
        [join(physicalMain, '..', 'external-result-v1.md')]: result,
        [join(installedSkill, 'SKILL.md')]: `---\nname: ${entryPoint}\n---\n`,
        [join(installedSkill, 'capability-provider.json')]: JSON.stringify({
          entryPoint,
          slot,
          contractVersions: [1],
          inputs: { change: 'reviewed diff' },
          outputs: { report: 'native assessment' },
          failure: 'stop',
        }),
      },
      moduleDirectory,
      cwd,
    )
    if (platform === 'darwin') fs.symlinkSync('/private/tmp', '/tmp')
    return resolveWorkflowReviewProviders(
      fs,
      { main, cwd, project: { asset_registries: {} } },
      ENGINES.claude,
      { name: 'team' },
    )
  }

  it.each(['darwin', 'linux'] as const)(
    'pins both prompts beneath the %s project directory',
    platform => {
      const { bindings } = resolveWithPrompt('prompts/result-v1.md', platform)
      expect(bindings.find(binding => binding.slot === slot)).toMatchObject({
        installedEntryPoint: entryPoint,
        prompts: { request: { text: request }, result: { text: result } },
      })
    },
  )

  it('rejects an existing result prompt outside the project source', () => {
    expect(() => resolveWithPrompt('../../../../../external-result-v1.md', 'linux')).toThrow(
      /team.*review\.assess-coupling.*result.*outside.*correct/i,
    )
  })
})
