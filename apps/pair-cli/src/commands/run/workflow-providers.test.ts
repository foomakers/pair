import { InMemoryFileSystemService } from '@pair/content-ops'
import { join } from 'node:path'
import { expect, it } from 'vitest'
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
