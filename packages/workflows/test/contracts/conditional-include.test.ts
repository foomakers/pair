import { describe, expect, it } from 'vitest'
import { expand, expandedWorkflowSource } from '../../src/expand'
import { next, record, start, type RunDirectory } from '../../src/engine'
import { createMemoryFiles } from '../../src/engine/memory-files'
import { parseWorkflow } from '../../src/grammar/parse'

const file = (name: string, steps: string, head = '') => ({
  file: `${name}.yaml`,
  text: `version: 1\nname: ${name}\n${head}steps:\n${steps}\n`,
})
const SHARED = file(
  'shared',
  '  first: { kind: generic, skill: x }\n  second: { kind: generic, skill: x, needs: [first] }',
)
const OUTER = file('outer', '  inner: { uses: shared, when: { has: [on] } }')
const resolve = (name: string) => ({ shared: SHARED, outer: OUTER })[name]
const OK = { status: 'ok', summary: 'done' } as const
const DIR = '/runs/group-841'

/** A card whose labels are `labels`, counting how often its facts are read. */
const card = (...labels: string[]) => {
  const reads = { count: 0 }
  return { reads, facts: async () => (reads.count++, { labels }) }
}

async function open(root: ReturnType<typeof file>) {
  const expanded = expand(root, resolve)
  expect(expanded.errors).toEqual([])
  const source = expandedWorkflowSource(expanded.workflow!, root)
  const run: RunDirectory = { files: createMemoryFiles(), dir: DIR }
  await start(run, source, { card: '841' })
  return { run, source }
}
const states = (run: RunDirectory) =>
  Object.fromEntries(
    Object.entries(
      (
        JSON.parse(run.files.readFileSync(`${DIR}/state.json`)) as {
          steps: Record<string, { state: string }>
        }
      ).steps,
    ).map(([id, step]) => [id, step.state]),
  )

const TWICE = file(
  'root',
  `  prep: { kind: generic, skill: x }
  a: { uses: shared, when: { has: [on] } }
  b: { uses: shared, when: { has: [off] } }
  after: { kind: generic, skill: x, needs: [a, b] }`,
)

describe('conditional include (#841)', () => {
  it('qualifies a twice-included file and gives each include one entry step (AC-4)', () => {
    const { workflow } = expand(TWICE, resolve)
    expect(workflow?.steps.map(step => step.id)).toEqual([
      'prep',
      'a',
      'a/first',
      'a/second',
      'b',
      'b/first',
      'b/second',
      'after',
    ])
    expect(workflow?.steps.find(step => step.id === 'after')?.needs).toEqual([
      'a',
      'a/first',
      'a/second',
      'b',
      'b/first',
      'b/second',
    ])
  })

  it('decides once, skips the false group and runs the shared successor (AC-2, AC-3, AC-6)', async () => {
    const { run } = await open(TWICE)
    const facts = card('on')
    await next(run, facts.facts)
    await record(run, 'prep', OK)
    expect((await next(run, facts.facts)).ready.map(step => step.id)).toEqual(['a/first'])
    await record(run, 'a/first', OK)
    await next(run, facts.facts)
    await record(run, 'a/second', OK)
    const last = await next(run, facts.facts)
    expect(last.ready.map(step => step.id)).toEqual(['after'])
    expect(last.skipped?.map(step => step.id)).toEqual(['b', 'b/first', 'b/second'])
    expect(states(run)).toMatchObject({ a: 'ok', b: 'skipped', 'b/first': 'skipped' })
    // one read per entry condition: a members never read the card again
    expect(facts.reads.count).toBe(2)
  })

  it('skips the group when the condition is unknown, under negation too (AC-3)', async () => {
    const root = file(
      'root',
      `  prep: { kind: generic, skill: x }
  g: { uses: shared, when: { not: { output: prep.result, is: [no] } } }
  after: { kind: generic, skill: x }`,
    )
    const { run } = await open(root)
    await next(run)
    await record(run, 'prep', OK)
    const result = await next(run)
    expect(result.ready.map(step => step.id)).toEqual(['after'])
    expect(result.skipped?.map(step => step.id)).toEqual(['g', 'g/first', 'g/second'])
  })

  it('skips an inner include under a skipped outer group without evaluating it (AC-3)', async () => {
    const root = file(
      'root',
      '  o: { uses: outer, when: { has: [off] } }\n  after: { kind: generic, skill: x }',
    )
    const { run } = await open(root)
    const facts = card('on')
    const result = await next(run, facts.facts)
    expect(result.skipped?.map(step => step.id)).toEqual([
      'o',
      'o/inner',
      'o/inner/first',
      'o/inner/second',
    ])
    expect(facts.reads.count).toBe(1)
  })

  it('keeps the local guard of an inner step once the group is active (AC-7)', async () => {
    const guarded = file(
      'shared',
      '  first: { kind: generic, skill: x }\n  second: { kind: generic, skill: x, when: { has: [never] } }',
    )
    const root = file('root', '  g: { uses: shared, when: { has: [on] } }')
    const expanded = expand(root, () => guarded)
    const run: RunDirectory = { files: createMemoryFiles(), dir: DIR }
    await start(run, expandedWorkflowSource(expanded.workflow!, root), { card: '841' })
    const facts = card('on')
    await next(run, facts.facts)
    await record(run, 'g/first', OK)
    expect((await next(run, facts.facts)).skipped?.map(step => step.id)).toEqual(['g/second'])
  })

  it('exposes no outputs from a skipped group to its readers (AC-5)', async () => {
    const root = file(
      'root',
      `  g: { uses: shared, when: { has: [off] } }
  after: { kind: generic, skill: x, when: { output: g.result, exists: true } }`,
    )
    const { run } = await open(root)
    const result = await next(run, card('on').facts)
    expect(result.skipped?.map(step => step.id)).toEqual(['g', 'g/first', 'g/second', 'after'])
  })

  it('reuses a recorded group decision on resume (AC-9)', async () => {
    const { run, source } = await open(TWICE)
    await next(run, card('on').facts)
    await record(run, 'prep', OK)
    await next(run, card('on').facts)
    await record(run, 'a/first', OK)
    expect((await start(run, source, { card: '841' })).status).toBe('resumed')
    const facts = card()
    const resumed = await next(run, facts.facts)
    expect(resumed.ready.map(step => step.id)).toEqual(['a/second'])
    expect(facts.reads.count).toBe(0)
  })

  it.each([
    ['conditional', 'when: { output: result, equals: ready }'],
    ['prompt', 'prompt: Is it ready?'],
  ])('skips an included loop without evaluating its %s exit (R866-01)', async (_, condition) => {
    const nested = file(
      'shared',
      `  rounds:
    kind: loop
    until:
      step: work
      condition:
        - ${condition}
          do: complete
      max: 2
      on-max: fail
    steps:
      work: { kind: generic, skill: x, outputs: { result: [ready, waiting] } }`,
    )
    const root = file(
      'root',
      '  g: { uses: shared, when: { has: [on] } }\n  after: { kind: generic, skill: x, needs: [g] }',
    )
    const expanded = expand(root, () => nested)
    expect(expanded.errors).toEqual([])
    let evaluations = 0
    const run: RunDirectory = {
      files: createMemoryFiles(),
      dir: DIR,
      evaluateUntil: async () => {
        evaluations++
        return true
      },
    }
    await start(run, expandedWorkflowSource(expanded.workflow!, root), { card: '841' })
    const before = JSON.parse(run.files.readFileSync(`${DIR}/state.json`)).loops?.['g/rounds']
    const result = await next(run, card().facts)
    expect(result.ready.map(step => step.id)).toEqual(['after'])
    expect(states(run)['g/rounds']).toBe('skipped')
    expect(evaluations).toBe(0)
    const state = JSON.parse(run.files.readFileSync(`${DIR}/state.json`))
    expect(state.loops?.['g/rounds']).toEqual(before)
  })

  it('decides again in every loop round', async () => {
    const root = file(
      'root',
      `  rounds:
    kind: loop
    until: work
    max: 2
    on-max: fail
    steps:
      work: { kind: generic, skill: x }
      g: { uses: shared, when: { has: [on] } }`,
    )
    const expanded = expand(root, resolve)
    expect(expanded.errors).toEqual([])
    const run: RunDirectory = { files: createMemoryFiles(), dir: DIR }
    await start(run, expandedWorkflowSource(expanded.workflow!, root), { card: '841' })
    const facts = card('on')
    await next(run, facts.facts)
    await record(run, 'rounds/work', { status: 'failed', summary: 'again' })
    const entered = await next(run, facts.facts)
    expect(entered.ready.map(step => step.id)).toEqual(['rounds/g/first'])
    expect(facts.reads.count).toBe(1)
    await record(run, 'rounds/g/first', OK)
    await next(run, facts.facts)
    await record(run, 'rounds/g/second', OK)
    expect((await next(run, facts.facts)).ready.map(step => step.id)).toEqual(['rounds/work'])
    await record(run, 'rounds/work', { status: 'failed', summary: 'again' })
    expect((await next(run, facts.facts)).ready.map(step => step.id)).toEqual(['rounds/g/first'])
    expect(facts.reads.count).toBe(2)
  })
})

describe('include declaration (#841 AC-1, AC-8)', () => {
  it.each([
    ['both', '  g: { kind: generic, skill: x, uses: shared }'],
    ['neither', '  g: { skill: x }'],
  ])('rejects a step with %s of kind and uses before launch', (_, steps) => {
    const result = parseWorkflow(file('root', steps).text, 'root.yaml')
    expect(result.errors.map(error => error.key)).toEqual(['steps.g'])
  })

  it('rejects with for a param the callee did not declare (AC-8)', () => {
    const root = file('root', '  g: { uses: shared, with: { undeclared: 1 } }')
    expect(expand(root, resolve).errors[0]?.problem).toContain("unknown param 'undeclared'")
  })

  it('rejects a conditional include that fans out per card', () => {
    const root = file('root', '  g: { uses: shared, each: cards, when: { has: [on] } }')
    expect(expand(root, resolve).errors[0]?.problem).toContain('each card')
  })
})
