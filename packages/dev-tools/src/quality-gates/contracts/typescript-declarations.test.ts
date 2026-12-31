import { fileSystemService as fs } from '@pair/content-ops'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { resolve as resolveTestDir } from 'node:path'

const TEST_DIR = resolveTestDir(__dirname, '..')

const root = resolve(TEST_DIR, '../../../..')
const compiler = join(root, 'packages/dev-tools/node_modules/@typescript/native/bin/tsc')

const publicEntries = [
  ['apps/pair-cli', 'pair-cli', ''],
  ['packages/content-ops', 'content-ops', ''],
  ['packages/content-ops', 'content-ops', '/file-system'],
  ['packages/content-ops', 'content-ops', '/http'],
  ['packages/content-ops', 'content-ops', '/ops/SyncOptions'],
  ['packages/content-ops', 'content-ops', '/test-utils/in-memory-fs'],
  ['packages/workflows', 'workflows', ''],
  ['packages/workflows', 'workflows', '/cli'],
  ['packages/workflows', 'workflows', '/worktree'],
]

const quotaConsumer = `
import { createQuotaPause } from '@pair/workflows'
export const sleep: Parameters<typeof createQuotaPause>[1]['sleep'] = async (_ms, signal) => {
  const wake = () => {}
  signal?.addEventListener('abort', wake, { once: true })
  signal?.removeEventListener('abort', wake)
}
`

it.each(publicEntries)(
  '#757 AC-2: %s resolves %s%s with explicit consumer types',
  (workspace, name, entry) => {
    const cwd = fs.mkdtempSync(join(tmpdir(), 'pair-declaration-consumer-'))
    try {
      const scope = join(cwd, 'node_modules/@pair')
      fs.mkdirSync(scope, { recursive: true })
      fs.symlinkSync(join(root, workspace), join(scope, name))
      const consumer = `export * from '@pair/${name}${entry}'\n`
      fs.writeFileSync(
        join(cwd, 'consumer.ts'),
        name === 'workflows' && entry === '' ? consumer + quotaConsumer : consumer,
      )
      fs.writeFileSync(
        join(cwd, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            lib: ['ES2022'],
            target: 'ES2022',
            module: 'NodeNext',
            strict: true,
            types: [],
            noEmit: true,
          },
          files: ['consumer.ts'],
        }),
      )

      const check = spawnSync(process.execPath, [compiler, '--pretty', 'false'], {
        cwd,
        encoding: 'utf8',
      })
      expect(check.error).toBeUndefined()
      expect(check.status, check.stdout + check.stderr).toBe(0)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  },
)
