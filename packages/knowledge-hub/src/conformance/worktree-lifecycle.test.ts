import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '../../../..')

describe('worktree lifecycle (#948)', () => {
  it('proves ownership, resume, exact merged head and selective removal with real Git', () => {
    const output = execFileSync(
      process.execPath,
      ['--test', join(root, 'qa/contracts/worktree-lifecycle-948.test.mjs')],
      { cwd: root, encoding: 'utf8', timeout: 45_000 },
    )
    expect(output).toMatch(/fail\s+0/)
  }, 45_000)
})
