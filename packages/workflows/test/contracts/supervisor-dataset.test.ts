import { existsSync, readFileSync } from 'node:fs'
import { resolve as resolveTestDir } from 'node:path'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validate } from '../../src/validate'

const TEST_DIR = resolveTestDir(__dirname, '..')

const dir = resolve(TEST_DIR, '../../knowledge-hub/dataset/.pair/adoption/tech/workflows')
const source = (name: string) => {
  const file = resolve(dir, `${name}.yaml`)
  return existsSync(file) ? { file, text: readFileSync(file, 'utf8') } : undefined
}
const deps = {
  skillExists: (name: string) => name !== 'classify-risk',
  gateKeys: ['target:pr'],
  launchInputs: ['card'],
  isSafeText: () => true,
  resolveWorkflow: source,
}

describe('#737 AC-9 default supervisor dataset', () => {
  it('validates an existing shipped workflow as a control', () => {
    const delivery = source('delivery')!
    expect(validate(delivery.text, delivery.file, deps).errors).toEqual([])
  })

  it('installs a valid workflow resolvable through uses: supervisor', () => {
    const supervisor = source('supervisor')
    expect(supervisor).toBeDefined()
    if (!supervisor) return
    expect(validate(supervisor.text, supervisor.file, deps).errors).toEqual([])
    const parent = `version: 1\nname: parent\nsupervisor: { uses: supervisor, mode: on-demand, on: [blocked] }\nsteps:\n  work: { kind: generic, skill: my-skill }\n`
    expect(validate(parent, 'parent.yaml', deps).errors).toEqual([])
  })

  it.each([
    ['dirty worktree', /dirty\s+worktree/i],
    ['stale base', /stale\s+base/i],
    ['quota', /quota/i],
    ['authentication', /auth(?:entication)?/i],
    ['stall', /stall/i],
  ])('covers %s in the workflow prompt', (_scenario, pattern) => {
    const supervisor = source('supervisor')
    expect(supervisor).toBeDefined()
    if (!supervisor) return
    const result = validate(supervisor.text, supervisor.file, deps)
    const prompts = result.workflow?.steps.map(step => step.prompt?.text ?? '').join('\n') ?? ''
    expect(prompts).toMatch(pattern)
  })
})
