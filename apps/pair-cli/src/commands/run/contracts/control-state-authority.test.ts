import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolve as resolveTestDir } from 'node:path'

const TEST_DIR = resolveTestDir(__dirname, '..')

describe('pair-next control-state authority', () => {
  it('ships one executable in the installed skill dataset', () => {
    expect(
      existsSync(
        resolve(
          TEST_DIR,
          '../../../../../packages/knowledge-hub/dataset/.skills/next/control-state.mjs',
        ),
      ),
    ).toBe(true)
  })
})
