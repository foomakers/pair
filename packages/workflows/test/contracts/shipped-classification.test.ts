import { fileSystemService } from '@pair/content-ops'
import { resolve as resolveTestDir } from 'node:path'
import { resolve } from 'node:path'
import { parse } from 'yaml'
import { next, record, start } from '../../src/engine'
import { createMemoryFiles } from '../../src/engine/memory-files'
import { expand, expandedWorkflowSource } from '../../src/expand'
import { validate } from '../../src/validate'

const TEST_DIR = resolveTestDir(__dirname, '..')

const root = resolve(TEST_DIR, '../../..')
const copies = ['.pair', 'packages/knowledge-hub/dataset/.pair']
const names = [
  'quick',
  'refinement',
  'delivery',
  'full',
  'review-with-providers',
  'review-and-gate-with-providers',
]
const source = (copy: string, name: string) => {
  const file = resolve(root, copy, 'adoption/tech/workflows', `${name}.yaml`)
  return { file, text: fileSystemService.readFileSync(file) }
}
const deps = (
  copy: string,
  override?: (name: string) => ReturnType<typeof source> | undefined,
) => ({
  skillExists: (name: string) => name.startsWith('pair-'),
  gateKeys: [],
  gateTargets: ['increment', 'pr'],
  launchInputs: ['card'],
  isSafeText: () => true,
  canCommentOnCard: true,
  resolveWorkflow: (child: string) => override?.(child) ?? source(copy, child),
})
/** The expanded step ids and the kind of each step of a shipped workflow. */
const expanded = (copy: string, name: string, override?: Parameters<typeof deps>[1]) =>
  validate(source(copy, name).text, source(copy, name).file, deps(copy, override)).workflow
    ?.steps ?? []

describe.each(copies)('#843 classify-risk library: %s', copy => {
  it.each(names)('%s validates without warnings', name => {
    const { text, file } = source(copy, name)
    const result = validate(text, file, deps(copy))
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('assesses with the classify skill then publishes with labels (AC-1)', () => {
    const library = parse(source(copy, 'classify-risk').text)
    expect(library.outputs).toEqual({ from: 'assess' })
    expect(Object.keys(library.steps)).toEqual(['assess', 'publish'])
    expect(library.steps.assess).toMatchObject({
      kind: 'classify',
      skill: 'pair-capability-classify',
    })
    expect(library.steps.publish.kind).toBe('labels')
    expect(library.params.mode.default).toBe('initial')
  })

  it('refinement includes it once, initial; review workflows reassess (AC-4)', () => {
    const ids = (name: string) => expanded(copy, name).map(step => step.id)
    expect(ids('refinement')).toEqual(['refine', 'classify/assess', 'classify/publish', 'tasks'])
    expect(ids('review-with-providers')).toEqual([
      'implement',
      'classify/assess',
      'classify/publish',
      'review',
    ])
    expect(ids('quick').filter(id => id.startsWith('classify/'))).toEqual([
      'classify/assess',
      'classify/publish',
    ])
    const delivery = parse(source(copy, 'delivery').text)
    const round = copy === '.pair' ? 'review-rounds' : 'rounds'
    expect(
      expanded(copy, 'delivery')
        .find(step => step.id === round)
        ?.steps?.map(step => step.id),
    ).toEqual(['classify/assess', 'classify/publish', 'review', 'fix'])
    expect(delivery.steps[round].steps.classify.with.mode).toBe('reassess')
    expect(delivery.steps['final-classify'].with.mode).toBe('reassess')
    const modes = names
      .filter(name => name !== 'full' && name !== 'delivery')
      .map(name => parse(source(copy, name).text).steps.classify.with.mode)
    expect(modes.sort()).toEqual(['initial', 'reassess', 'reassess', 'reassess'])
  })

  it('reassesses the fixed head in the next review round (AC-4)', async () => {
    const root = source(copy, 'delivery')
    const round = copy === '.pair' ? 'review-rounds' : 'rounds'
    const { workflow, errors } = validate(root.text, root.file, deps(copy))
    expect(errors).toEqual([])
    const run = { dir: '/runs/843-delivery', files: createMemoryFiles() }
    const firstHead = 'a'.repeat(40)
    const fixedHead = 'b'.repeat(40)
    await start(run, expandedWorkflowSource(workflow!, root), { card: '843' })
    const current = async () => (await next(run)).ready[0]!
    const finish = async (result: Parameters<typeof record>[2]) =>
      record(run, (await current()).id, result)
    await finish({
      status: 'ok',
      summary: 'implement',
      pr: 863,
      branch: 'story',
      head: firstHead,
    })
    const assessed = {
      status: 'ok',
      summary: 'assess',
      tier: 'risk:red',
      assessed: 'risk:red',
      kept: false,
      labelTarget: 'pr',
    } as const
    const published = {
      status: 'ok' as const,
      summary: 'publish',
      added: ['risk:red'],
      removed: [],
    }
    expect((await current()).kind).toBe('classify')
    await finish(assessed)
    await finish(published)
    expect((await current()).id).toBe(`${round}/review`)
    await finish({
      status: 'failed',
      summary: 'review',
      verdict: 'changes-requested',
      reviewedHead: firstHead,
      reportPath: 'review.md',
      findings: [{ id: 'F1', title: 'finding', severity: 'Major', blocking: true, origin: 'new' }],
    })
    expect((await current()).id).toBe(`${round}/fix`)
    await finish({ status: 'ok', summary: 'fix', head: fixedHead, resolutions: [] })
    expect(await current()).toMatchObject({
      id: `${round}/classify/assess`,
      args: { mode: 'reassess' },
      inputs: { pr: 863, head: fixedHead },
    })
    await finish(assessed)
    expect(await current()).toMatchObject({
      id: `${round}/classify/publish`,
      inputs: { pr: 863, labelTarget: 'pr', tier: 'risk:red' },
    })
    await finish(published)
    expect(await current()).toMatchObject({
      id: `${round}/review`,
      inputs: { pr: 863, head: fixedHead },
    })
  })

  it('no shipped step sets with.classify (AC-7)', () => {
    for (const name of names)
      expect(source(copy, name).text).not.toMatch(/classify:\s*(true|false)/)
  })

  it('a project classify-risk file replaces the shipped one and is named (AC-5)', () => {
    const own = {
      file: '/project/.pair/adoption/tech/workflows/classify-risk.yaml',
      text: source(copy, 'classify-risk').text.replace(
        'pair-capability-classify',
        'pair-own-classify',
      ),
    }
    const { workflow, origins } = expand(source(copy, 'quick'), child =>
      child === 'classify-risk' ? own : source(copy, child),
    )
    expect(workflow?.steps.find(step => step.id === 'classify/assess')?.skill).toBe(
      'pair-own-classify',
    )
    expect(origins['classify/assess']?.file).toBe(own.file)
  })

  it('rejects with.classify naming step, key and fix (AC-7)', () => {
    const text = source(copy, 'quick').text.replace(
      '  review:\n    kind: review\n',
      '  review:\n    kind: review\n    with: { classify: false }\n',
    )
    const result = validate(text, 'quick.yaml', deps(copy))
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        key: 'steps.review.with.classify',
        problem: expect.stringContaining("step 'review'"),
        fix: expect.stringContaining('classify-risk'),
      }),
    )
  })

  it('composes refinement then delivery in full', () => {
    const full = parse(source(copy, 'full').text)
    expect((Object.values(full.steps) as Array<{ uses: string }>).map(step => step.uses)).toEqual([
      'refinement',
      'delivery',
    ])
  })
})

it('keeps the dataset and .pair copies of the library identical (AC-1)', () => {
  expect(source('.pair', 'classify-risk').text).toBe(
    source('packages/knowledge-hub/dataset/.pair', 'classify-risk').text,
  )
})
