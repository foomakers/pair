import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from 'yaml'
import { workflowLabels } from '../../src/cli/workflow-labels'
import { expandedWorkflowSource } from '../../src/expand'
import { next, record, start } from '../../src/engine'
import { createMemoryFiles } from '../../src/engine/memory-files'
import type { StepLaunch } from '../../src/engine'
import { validate } from '../../src/validate'

const dir = resolve(__dirname, '../../../knowledge-hub/dataset/.pair/adoption/tech/workflows')
const text = (name: string) => readFileSync(resolve(dir, `${name}.yaml`), 'utf8')
const publish = parse(text('classify-risk')).steps.publish

/** The tier the skill publishes: the assessed one, or in reassess the higher of existing and assessed. */
const publishStep = (tier: string, target = 'card'): StepLaunch =>
  ({
    id: 'classify/publish',
    kind: 'labels',
    uses: '',
    with: publish.with,
    inputs: { card: '843', pr: 863, tier, labelTarget: target },
    contract: {
      inputs: {
        type: 'object',
        properties: { tier: { type: 'string' }, labelTarget: { type: 'string' } },
      },
    },
    attempt: 1,
  }) as unknown as StepLaunch

const adapter = (labels: string[], prLabels: string[] = []) => {
  const writes: unknown[] = []
  const call = async (action: string, ref: string, data?: unknown) => {
    if (action === 'workflow-card') return { labels }
    if (action === 'pr-labels') return { labels: prLabels }
    writes.push({ action, ref, ...(data as object) })
    const { add = [], remove = [] } = data as { add: string[]; remove: string[] }
    return { added: add, removed: remove, error: null }
  }
  return { call, writes }
}

it('a risk when after the include finds its producer (AC-8)', () => {
  const root = `version: 1
name: guarded
steps:
  classify: { uses: classify-risk }
  guarded: { kind: gate, with: { checks: [head-unchanged] }, when: { has: [risk:red] } }
`
  const result = validate(root, 'guarded.yaml', {
    skillExists: (name: string) => name.startsWith('pair-'),
    gateKeys: [],
    launchInputs: ['card', 'pr', 'head'],
    isSafeText: () => true,
    resolveWorkflow: (name: string) => ({ file: `${name}.yaml`, text: text(name) }),
  })
  expect(result.errors).toEqual([])
  expect(result.warnings.filter(warning => warning.key.includes('guarded'))).toEqual([])
})

describe('#843 classify-risk publication (AC-2, AC-3, AC-6)', () => {
  it('initial replaces only the risk prefix label (AC-2)', async () => {
    const { call, writes } = adapter(['risk:green', 'user story'])
    await workflowLabels(call)(publishStep('risk:red'))
    expect(writes).toEqual([
      { action: 'label-card', ref: '843', add: ['risk:red'], remove: ['risk:green'] },
    ])
  })

  it('reassess raises, and writes nothing for an equal tier or one kept above the assessed (AC-3)', async () => {
    const raise = adapter(['risk:green'], ['risk:yellow', 'review'])
    await workflowLabels(raise.call)(publishStep('risk:red', 'pr'))
    expect(raise.writes).toEqual([
      { action: 'label-pr', ref: '863', add: ['risk:red'], remove: ['risk:yellow'] },
    ])
    // assess outputs the existing (higher) tier when it assessed lower
    const kept = adapter(['risk:green'], ['risk:red'])
    await workflowLabels(kept.call)(publishStep('risk:red', 'pr'))
    expect(kept.writes).toEqual([])
  })

  it('a missing existing label is no floor (AC-3)', async () => {
    const { call, writes } = adapter(['risk:red'], ['review'])
    await workflowLabels(call)(publishStep('risk:green', 'pr'))
    expect(writes).toEqual([{ action: 'label-pr', ref: '863', add: ['risk:green'], remove: [] }])
  })

  it('a failed or invalid assess never reaches publish (AC-6)', async () => {
    const check = {
      skillExists: (name: string) => name.startsWith('pair-'),
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
      resolveWorkflow: (name: string) => ({ file: `${name}.yaml`, text: text(name) }),
    }
    const root = { file: 'refinement.yaml', text: text('refinement') }
    const { workflow } = validate(root.text, root.file, check)
    for (const result of [
      { status: 'failed', reason: 'boom', summary: 'x' },
      {
        status: 'ok',
        summary: 'x',
        tier: 'risk:purple',
        assessed: 'risk:red',
        kept: false,
        labelTarget: 'card',
      },
    ]) {
      const run = { dir: '/runs/843', files: createMemoryFiles() }
      await start(run, expandedWorkflowSource(workflow!, root), { card: '843' })
      await record(run, 'refine', {
        status: 'ok',
        summary: 'r',
        boardStatus: 'Draft',
        openQuestions: [],
      })
      expect((await next(run)).ready[0]?.id).toBe('classify/assess')
      await record(run, 'classify/assess', result as never)
      expect((await next(run)).ready.map(step => step.id)).not.toContain('classify/publish')
    }
  })
})
