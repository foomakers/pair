import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(import.meta.dirname, '../../..')
const work = mkdtempSync(join(tmpdir(), 'pair-postbuild-'))
try {
  const packageRoot = join(work, 'apps/pair-cli')
  mkdirSync(join(packageRoot, 'dist'), { recursive: true })
  cpSync(join(root, 'apps/pair-cli/package.json'), join(packageRoot, 'package.json'))
  cpSync(
    join(root, 'apps/pair-cli/scripts/postbuild.js'),
    join(packageRoot, 'scripts/postbuild.js'),
  )
  const dataset = 'packages/knowledge-hub/dataset'
  const maps = '.pair/adoption/tech/capability-providers'
  const assets = {
    'control-state.mjs': '.skills/next/control-state.mjs',
    'worktree-inventory.mjs': '.skills/capability/workflow/scripts/worktree.mjs',
    'capability-providers/capability-provider.mjs':
      '.pair/knowledge/assets/capability-provider.mjs',
    'capability-providers/default.yaml': `${maps}/default.yaml`,
    'capability-providers/team-review.yaml': `${maps}/team-review.yaml`,
    'factories/default.yaml': '.pair/adoption/tech/factories/default.yaml',
  }
  for (const source of Object.values(assets)) {
    const installed = join(work, dataset, source)
    mkdirSync(resolve(installed, '..'), { recursive: true })
    cpSync(join(root, dataset, source), installed)
  }
  const migrations = 'apps/pair-cli/src/fleet/server/migrations'
  cpSync(join(root, migrations), join(work, migrations), { recursive: true })
  const result = spawnSync(process.execPath, [join(packageRoot, 'scripts/postbuild.js')], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  for (const [asset, source] of Object.entries(assets)) {
    assert.deepEqual(
      readFileSync(join(packageRoot, 'dist/assets', asset)),
      readFileSync(join(root, dataset, source)),
      asset,
    )
  }
  assert.deepEqual(
    readFileSync(join(packageRoot, 'dist/fleet/server/migrations/001-init.sql')),
    readFileSync(join(root, migrations, '001-init.sql')),
    'fleet migrations',
  )
  console.log(
    'pass: postbuild copied authoritative resolvers, provider maps, factories and fleet migrations into built CLI',
  )
} finally {
  rmSync(work, { recursive: true, force: true })
}
