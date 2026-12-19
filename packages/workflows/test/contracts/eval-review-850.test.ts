import { fileSystemService } from '@pair/content-ops'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { validate } from '../../src/validate'
import { expand } from '../../src/expand'
import { simulate } from '../../src/simulate'
import {
  parseConfiguration,
  selectConfiguration,
  settingsFor,
  checkAgainstEngines,
} from '../../src/configuration'
import { applyProjectConfig } from '../../src/cli/project-config'
const { mkdtempSync, cpSync, readFileSync, rmSync, writeFileSync, existsSync } = fileSystemService

const fixtures = resolve(__dirname, '../fixtures/issue-850')
const shipped = resolve(
  __dirname,
  '../../../knowledge-hub/dataset/.pair/adoption/tech/workflows/classify-risk.yaml',
)
const dirs: string[] = []
const stage = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-850-'))
  dirs.push(dir)
  cpSync(fixtures, dir, { recursive: true })
  return dir
}
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })))
const deps = {
  skillExists: (name: string) => name === 'test-skill' || name.startsWith('pair-'),
  gateKeys: [],
  launchInputs: ['card', 'pr'],
  isSafeText: () => true,
  resolveWorkflow: (name: string) =>
    name === 'classify-risk' ? { file: shipped, text: readFileSync(shipped) } : undefined,
}

describe('issue 850 deterministic eval contract', () => {
  it('diagnoses invalid output, validates staged correction and preserves originals', () => {
    const dir = stage()
    const names = ['workflow.yaml', 'invalid.yaml', 'config.yaml', 'pair.config.json']
    const before = names.map(name => readFileSync(join(dir, name)))
    const invalid = readFileSync(join(dir, 'invalid.yaml'))
    const errors = validate(invalid, join(dir, 'workflow.yaml'), deps).errors
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'steps.classify.when.output',
          problem: expect.stringContaining("no output 'missing'"),
        }),
      ]),
    )
    const corrected = join(stage(), 'workflow.yaml')
    writeFileSync(corrected, invalid.replaceAll('assess.missing', 'assess.tier'))
    expect(validate(readFileSync(corrected), corrected, deps).errors).toEqual([])
    expect(names.map(name => readFileSync(join(dir, name)))).toEqual(before)
  })
  it('resolves the project mapping and validates the selected configuration', () => {
    const dir = stage()
    const project = applyProjectConfig(
      { existsSync, readFileSync: path => readFileSync(path) },
      {},
      dir,
    )
    const selected = selectConfiguration({
      workflow: 'workflow',
      engine: 'test-engine',
      workflows: project?.workflows as never,
    })
    expect(selected).toEqual({ name: 'config', via: 'pair.config.json workflows.workflow' })
    const file = join(dir, `${selected!.name}.yaml`)
    const parsed = parseConfiguration(readFileSync(file), file)
    expect(parsed.errors).toEqual([])
    const config = parsed.configuration!
    expect(settingsFor(config, { id: 'assess' })).toEqual({
      engine: 'test-engine',
      model: 'test-model',
      sources: { engine: 'defaults', model: 'step' },
    })
    const workflow = validate(
      readFileSync(join(dir, 'workflow.yaml')),
      join(dir, 'workflow.yaml'),
      deps,
    )
    expect(workflow.errors).toEqual([])
    expect(
      checkAgainstEngines(config, {
        file,
        steps: workflow.workflow!.steps,
        facts: {
          known: engine => engine === 'test-engine',
          installed: () => true,
          models: () => ['test-model'],
          supportsEffort: () => true,
        },
      }).errors,
    ).toEqual([])
  })
  it.each([
    ['green', { tier: 'green' }, 'skipped', 'run', 'run'],
    ['red', { tier: 'red' }, 'run', 'skipped', 'skipped'],
    ['missing', undefined, 'unknown', 'unknown', 'unknown'],
  ])('routes %s through the expanded dry-run plan', async (_label, output, ...expected) => {
    const [classify, green, notRed] = expected
    const dir = stage()
    const file = join(dir, 'workflow.yaml')
    const result = expand({ file, text: readFileSync(file) }, deps.resolveWorkflow)
    expect(result.errors).toEqual([])
    const simulation = await simulate(result.workflow!, output ? { assess: output } : {})
    expect(simulation.errors).toBeUndefined()
    if (!('steps' in simulation)) throw new Error('simulation failed')
    const verdict = (id: string) => simulation.steps.find(step => step.id === id)?.verdict
    expect(verdict('classify')).toBe(classify)
    expect(verdict('classify/assess')).toBe(classify === 'run' ? 'run' : 'skipped')
    expect(verdict('green')).toBe(green)
    expect(verdict('not-red')).toBe(notRed)
  })
  it('skips included children in dry-run when the include guard is false (#841, #844)', async () => {
    const dir = stage()
    const file = join(dir, 'workflow.yaml')
    const result = expand({ file, text: readFileSync(file) }, deps.resolveWorkflow)
    expect(result.errors).toEqual([])
    const simulation = await simulate(result.workflow!, { assess: { tier: 'green' } })
    expect(simulation.errors).toBeUndefined()
    if (!('steps' in simulation)) throw new Error('simulation failed')
    const verdict = (id: string) => simulation.steps.find(step => step.id === id)?.verdict
    expect(verdict('classify')).toBe('skipped')
    expect(verdict('classify/assess')).toBe('skipped')
    expect(verdict('classify/publish')).toBe('skipped')
  })

  it.each([
    ['true', { tier: 'red' }, 'run', 'run'],
    ['false', { tier: 'green' }, 'skipped', 'skipped'],
    ['unknown', undefined, 'unknown', 'skipped'],
  ])(
    'routes a conditional include inside a loop when guard is %s (#850)',
    async (_label, output, entry, child) => {
      const source = {
        file: 'loop.yaml',
        text: `version: 1
name: loop
steps:
  rounds:
    kind: loop
    until: classify
    max: 2
    on-max: fail
    steps:
      assess:
        kind: generic
        skill: test-skill
        outputs: { tier: [green, red] }
      classify:
        uses: classify-risk
        when: { output: assess.tier, is: red }
`,
      }
      const result = expand(source, deps.resolveWorkflow)
      expect(result.errors).toEqual([])
      const simulation = await simulate(
        result.workflow!,
        output ? { 'rounds/assess': [output] } : {},
      )
      expect(simulation.errors).toBeUndefined()
      if (!('steps' in simulation)) throw new Error('simulation failed')
      const verdict = (id: string) => simulation.steps.find(step => step.id === id)?.verdict
      expect(verdict('rounds/classify')).toBe(entry)
      expect(verdict('rounds/classify/assess')).toBe(child)
      expect(verdict('rounds/classify/publish')).toBe(child)
    },
  )
  it('suppresses loop children inside a false conditional include (R866-01)', async () => {
    const source = {
      file: 'outer.yaml',
      text: `version: 1
name: outer
steps:
  assess:
    kind: generic
    skill: test-skill
    outputs: { tier: [green, red] }
  guarded:
    uses: nested
    when: { output: assess.tier, is: red }
`,
    }
    const nested = {
      file: 'nested.yaml',
      text: `version: 1
name: nested
steps:
  rounds:
    kind: loop
    until: action
    max: 2
    on-max: fail
    steps:
      action:
        kind: generic
        skill: test-skill
`,
    }
    const result = expand(source, name => (name === 'nested' ? nested : undefined))
    expect(result.errors).toEqual([])
    const simulation = await simulate(result.workflow!, { assess: { tier: 'green' } })
    if (!('steps' in simulation)) throw new Error('simulation failed')
    expect(simulation.steps.find(step => step.id === 'guarded/rounds/action')?.verdict).toBe(
      'skipped',
    )
  })
})
