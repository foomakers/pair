import { describe, expect, it } from 'vitest'
import { expand, expandedWorkflowSource } from '.'
import { assignmentFor } from '../grammar'
import { parseWorkflow } from '../grammar/parse'
import { next, record, start } from '../engine'
import { createMemoryFiles } from '../engine/memory-files'

const source = (name: string, steps: string) => ({
  file: `${name}.yaml`,
  text: `version: 1\nname: ${name}\nsteps:\n${steps}\n`,
})

describe('workflow includes (AC-1)', () => {
  it('expands recursively in order and retains source positions', () => {
    const root = source(
      'root',
      '  before: { kind: generic, skill: x }\n  fix: { kind: generic, uses: shared }\n  after: { kind: generic, skill: x }',
    )
    const shared = source('shared', '  inner: { kind: generic, uses: nested }')
    const nested = source('nested', '  work: { kind: generic, skill: x }')
    const result = expand(root, name => ({ shared, nested })[name])
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps.map(step => step.id)).toEqual([
      'before',
      'fix/inner/work',
      'after',
    ])
    expect(result.origins['fix/inner/work']).toEqual({ file: 'nested.yaml', line: 4 })
  })
})

describe('include limits (AC-4)', () => {
  it('reports the include chain for a cycle', () => {
    const root = source('root', '  again: { kind: generic, uses: root }')
    expect(expand(root, () => root).errors[0]?.problem).toContain('root.yaml')
  })
})

describe('caller-options', () => {
  const run = (caller: string, steps: string, outputs = '') => {
    const root = {
      file: 'root.yaml',
      text: `version: 1\nname: root\nsteps:\n  call: { ${caller}, uses: shared }\n`,
    }
    const shared = {
      file: 'shared.yaml',
      text: `version: 1\nname: shared\nsteps:\n${steps}\n${outputs}`,
    }
    return expand(root, name => (name === 'shared' ? shared : undefined))
  }

  describe('include caller contract (AC-2, AC-3)', () => {
    it('forwards options to the selected output and failure routing to the last step', () => {
      const result = run(
        'kind: fix, with: { gates: [quality-gate] }, on-failed: stop',
        '  work: { kind: fix }\n  finish: { kind: generic, skill: finish }',
        'outputs: { from: work }',
      )
      expect(result.errors).toEqual([])
      expect(result.workflow?.steps[0]?.with).toEqual({ gates: ['quality-gate'] })
      expect(result.workflow?.steps[1]?.['on-failed']).toBe('stop')
    })

    it('rebases the resume route of an included workflow (#726)', () => {
      const result = run(
        'kind: generic',
        `  review: { kind: review }
  gate: { kind: gate, on-resume: { reason: head-changed, step: review } }`,
      )
      expect(result.errors).toEqual([])
      expect(result.workflow?.steps[1]).toMatchObject({
        id: 'call/gate',
        'on-resume': { reason: 'head-changed', step: 'call/review' },
      })
    })

    it('freezes an included return route and reads it back (#830)', () => {
      const root = {
        file: 'root.yaml',
        text: 'version: 1\nname: root\nsteps:\n  call: { kind: generic, uses: shared }\n',
      }
      const shared = {
        file: 'shared.yaml',
        text: `version: 1
name: shared
steps:
  review: { kind: review }
  gate: { kind: gate }
  align: { kind: generic, skill: x, return: { step: review, max: 1, on-max: fail, unchanged: gate } }
`,
      }
      const { workflow } = expand(root, name => (name === 'shared' ? shared : undefined))
      const frozen = expandedWorkflowSource(workflow!, root)
      const reread = parseWorkflow(frozen.text, frozen.file, true)
      expect(reread.errors).toEqual([])
      expect(reread.workflow?.steps[2]).toMatchObject({
        id: 'call/align',
        return: { step: 'call/review', unchanged: 'call/gate' },
      })
    })

    it('accepts the last step as the default output', () => {
      expect(run('kind: fix', '  work: { kind: fix }').errors).toEqual([])
    })

    it('rejects an incompatible selected output for a typed caller', () => {
      expect(run('kind: fix', '  work: { kind: generic, skill: x }').errors.length).toBeGreaterThan(
        0,
      )
    })

    it('allows a generic caller with an incompatible output', () => {
      expect(run('kind: generic', '  work: { kind: fix }').errors).toEqual([])
    })

    it.each([
      'context: [story]',
      'prompt: hello',
      'interactive: true',
      'gates: [quality-gate]',
      'state: none',
      'on-resume: { reason: head-moved, step: prior }',
    ])('rejects caller %s', option => {
      expect(run(`kind: fix, ${option}`, '  work: { kind: fix }').errors.length).toBeGreaterThan(0)
    })

    it('rejects with when the selected step has a different kind', () => {
      expect(
        run('kind: fix, with: { gates: [quality-gate] }', '  work: { kind: generic, skill: x }')
          .errors.length,
      ).toBeGreaterThan(0)
    })
  })

  describe('#723 assignment through an include (AC-6, AC-8)', () => {
    it.each([
      ['included workflow', '', 'bot-pair'],
      ['caller', ', assign: me', 'me'],
    ])('preserves leaf overrides over the %s default', (_source, override, expected) => {
      const root = {
        file: 'root.yaml',
        text: `version: 1
name: root
assign: mallory
steps:
  call: { kind: generic, uses: shared${override} }
`,
      }
      const shared = {
        file: 'shared.yaml',
        text: `version: 1
name: shared
assign: bot-pair
steps:
  build: { kind: implement }
  review: { kind: review, assign: alice }
`,
      }
      const result = expand(root, name => (name === 'shared' ? shared : undefined))
      expect(result.errors).toEqual([])
      const workflow = result.workflow!
      expect(workflow.steps.map(step => [step.id, assignmentFor(workflow, step)?.value])).toEqual([
        ['call/build', expected],
        ['call/review', 'alice'],
      ])
    })
  })

  it('#703 AC-4/7: preserves fan-out on an included refinement workflow', () => {
    const root = {
      file: 'discovery.yaml',
      text: `version: 1
name: discovery
steps:
  discover: { kind: brainstorm }
  refine: { kind: generic, uses: refinement, each: cards }
`,
    }
    const refinement = {
      file: 'refinement.yaml',
      text: `version: 1
name: refinement
steps:
  story: { kind: refine-story }
  tasks: { kind: plan-tasks }
`,
    }
    const result = expand(root, name => (name === 'refinement' ? refinement : undefined))
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps.some(step => step.each === 'cards')).toBe(true)
  })
})

describe('loop-resume', () => {
  it('resumes an expanded loop child and continues to the final included step (#699 AC-8)', async () => {
    const run = { files: createMemoryFiles(), dir: '/runs/loop-include-699' }
    const source = {
      file: 'root.yaml',
      text: `version: 1
name: root
steps:
  rounds:
    kind: loop
    until: work/two
    max: 2
    on-max: fail
    steps:
      work/one: { kind: generic, skill: ok }
      work/two: { kind: generic, skill: ok }
`,
    }
    await start(run, source, { card: '699' })
    expect((await next(run)).ready.map(step => step.id)).toEqual(['rounds/work/one'])
    await record(run, 'rounds/work/one', { status: 'failed', summary: 'retry' })
    expect((await start(run, source, { card: '699' })).status).toBe('resumed')
    expect((await next(run)).ready.map(step => step.id)).toEqual(['rounds/work/one'])
    await record(run, 'rounds/work/one', { status: 'ok', summary: 'done' })
    expect((await next(run)).ready.map(step => step.id)).toEqual(['rounds/work/two'])
  })
})

describe('needs', () => {
  const source = (name: string, steps: string) => ({
    file: `${name}.yaml`,
    text: `version: 1\nname: ${name}\nsteps:\n${steps}\n`,
  })
  const SHARED = source(
    'shared',
    '  first: { kind: generic, skill: x }\n  second: { kind: generic, skill: x, needs: [first] }\n  third: { kind: generic, skill: x, needs: [first] }',
  )
  const needsOf = (steps: readonly { id: string; needs?: readonly string[] }[]) =>
    Object.fromEntries(steps.map(step => [step.id, step.needs]))

  describe('#705 AC-8 includes and needs', () => {
    it('prefixes included needs like their ids', () => {
      const root = source(
        'root',
        '  before: { kind: generic, skill: x }\n  fix: { kind: generic, uses: shared, needs: [before] }',
      )
      const result = expand(root, name => ({ shared: SHARED })[name])
      expect(result.errors).toEqual([])
      expect(needsOf(result.workflow?.steps ?? [])).toMatchObject({
        'fix/first': ['before'],
        'fix/second': ['fix/first'],
        'fix/third': ['fix/first'],
      })
    })

    it('gives the first included steps the caller needs, and leaves the rest as declared', () => {
      const root = source(
        'root',
        '  a: { kind: generic, skill: x }\n  b: { kind: generic, skill: x }\n  fix: { kind: generic, uses: shared, needs: [a] }',
      )
      const result = expand(root, name => ({ shared: SHARED })[name])
      expect(needsOf(result.workflow?.steps ?? [])['fix/first']).toEqual(['a'])
      expect(needsOf(result.workflow?.steps ?? [])['fix/second']).toEqual(['fix/first'])
    })

    it('lets needs naming the caller wait for all its expanded steps', () => {
      const root = source(
        'root',
        '  fix: { kind: generic, uses: shared }\n  after: { kind: generic, skill: x, needs: [fix] }',
      )
      const result = expand(root, name => ({ shared: SHARED })[name])
      expect(needsOf(result.workflow?.steps ?? [])['after']).toEqual(
        expect.arrayContaining(['fix/second', 'fix/third']),
      )
    })
  })
})

describe('nested-output', () => {
  it('selects the output of a nested include (AC-2)', () => {
    const sources: Record<string, string> = {
      root: 'version: 1\nname: root\nsteps:\n  outer: { kind: fix, uses: shared }\n',
      shared:
        'version: 1\nname: shared\noutputs: { from: inner }\nsteps:\n  inner: { kind: fix, uses: leaf }\n',
      leaf: 'version: 1\nname: leaf\nsteps:\n  work: { kind: fix }\n',
    }
    const result = expand({ file: 'root.yaml', text: sources.root! }, name =>
      sources[name] ? { file: `${name}.yaml`, text: sources[name]! } : undefined,
    )
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps.map(step => step.id)).toEqual(['outer/inner/work'])
  })

  it('rebases loop references and binds typed caller outputs (INC-02)', () => {
    const sources: Record<string, string> = {
      root: `version: 1
name: root
steps:
  repair: { kind: fix, uses: shared }
  after: { kind: fix, when: { output: repair.pr, is: [1] } }
`,
      shared: `version: 1
name: shared
outputs: { from: work }
steps:
  repeat:
    kind: loop
    until: judge
    max: 2
    on-max: fail
    steps:
      judge: { kind: fix }
      next: { kind: fix, when: { output: repeat/judge.pr, is: [1] } }
  work: { kind: fix }
`,
    }
    const result = expand({ file: 'root.yaml', text: sources.root! }, name =>
      sources[name] ? { file: `${name}.yaml`, text: sources[name]! } : undefined,
    )
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps[0]?.steps?.[1]?.when?.output).toBe('repair/repeat/judge.pr')
    expect(result.workflow?.steps.at(-1)?.when?.output).toBe('repair/work.pr')
  })

  it('accepts nested output addresses only in frozen workflows (INC-08)', async () => {
    const { parseWorkflow } = await import('../grammar/parse')
    const text = `version: 1
name: root
steps:
  use/nested/judge: { kind: fix }
  use/nested/after: { kind: fix, when: { output: use/nested/judge.pr, is: [1] } }
`
    expect(parseWorkflow(text, 'root.yaml', true).errors).toEqual([])
    expect(parseWorkflow(text, 'root.yaml').errors.length).toBeGreaterThan(0)
  })
})

describe('output-contract', () => {
  const run = (caller: string, output: string) =>
    expand(
      {
        file: 'root.yaml',
        text: `version: 1\nname: root\nsteps:\n  call: { kind: ${caller}, uses: shared }\n`,
      },
      () => ({
        file: 'shared.yaml',
        text: `version: 1\nname: shared\n${output}\nsteps:\n  work: { kind: implement }\n`,
      }),
    )

  it('rejects a missing selected output for a generic caller (AC-2)', () => {
    expect(run('generic', 'outputs: { from: missing }').errors.length).toBeGreaterThan(0)
  })

  it('accepts a different output kind that covers the caller outputs (AC-2)', () => {
    expect(run('gate', '').errors).toEqual([])
  })
})

describe('resume-include', () => {
  it('retries a failed expanded step on resume (699 AC-1)', async () => {
    const run = { files: createMemoryFiles(), dir: '/runs/include-699' }
    const source = {
      file: 'root.yaml',
      text: 'version: 1\nname: root\nsteps:\n  shared/work: { kind: generic, skill: my-skill }\n',
    }
    await start(run, source, { card: '699' })
    expect((await next(run)).ready.map(step => step.id)).toEqual(['shared/work'])
    await record(run, 'shared/work', { status: 'failed', summary: 'failed' })
    expect((await start(run, source, { card: '699' })).status).toBe('resumed')
    expect((await next(run)).ready.map(step => step.id)).toEqual(['shared/work'])
  })
})
