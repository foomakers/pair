import { readFileSync } from 'node:fs'
import { resolve as resolveTestDir } from 'node:path'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { expand } from '../../src/expand'

const TEST_DIR = resolveTestDir(__dirname, '..')

const shipped = join(
  TEST_DIR,
  '../../knowledge-hub/dataset/.pair/adoption/tech/workflows/fix-tdd.yaml',
)
const fixTdd = { file: 'fix-tdd.yaml', text: readFileSync(shipped, 'utf8') }
const caller = {
  file: 'caller.yaml',
  text: 'version: 1\nname: caller\nsteps:\n  fix: { kind: fix, uses: fix-tdd }\n',
}

describe('fix-tdd include (#711 AC-1)', () => {
  it('expands to prepare, validate, fix, seal in order, with outputs from fix', () => {
    const result = expand(caller, name => (name === 'fix-tdd' ? fixTdd : undefined))
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps.map(step => step.id)).toEqual([
      'fix/prepare',
      'fix/validate',
      'fix/fix',
      'fix/seal',
    ])
    expect(result.workflow?.steps.find(step => step.id === 'fix/fix')?.kind).toBe('fix')
    expect(result.workflow?.steps.find(step => step.id === 'fix/seal')?.kind).toBe('gate')
  })
})
