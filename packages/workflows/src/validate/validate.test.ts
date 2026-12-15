import { validate, validatePlan, type ValidationDeps } from '.'
import { type Workflow } from '../grammar'
import { expect, it, describe } from 'vitest'

const deps: ValidationDeps = {
  skillExists: name =>
    ['pair-process-implement', 'pair-process-review', 'pair-process-fix', 'my-skill'].includes(
      name,
    ),
  gateKeys: ['quality-gate', 'smoke-tests'],
  launchInputs: ['card'],
  isSafeText: text => !text.includes('`') && !text.includes('\n'),
}

const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
    gates: [quality-gate]
  review:
    kind: review
`

const check = (text: string, over: Partial<ValidationDeps> = {}) =>
  validate(text, 'quick.yaml', { ...deps, ...over })
const allStops = 'escalate: { failed: stop, blocked: stop, needs-decision: stop }'

describe('validate (AC-3, AC-5)', () => {
  it('accepts a coherent workflow', () => {
    const { workflow, errors, warnings } = check(
      QUICK.replace('kind: implement', `kind: implement\n    ${allStops}`).replace(
        'kind: review',
        `kind: review\n    ${allStops}`,
      ),
    )
    expect(errors).toEqual([])
    expect(warnings).toEqual([])
    expect(workflow?.steps.map(step => step.id)).toEqual(['implement', 'review'])
  })

  it('reports a form error with the same position as the grammar (AC-2)', () => {
    const { workflow, errors } = check(QUICK.replace('version: 1', 'version: 2'))
    expect(workflow).toBeUndefined()
    expect(errors).toEqual([
      { file: 'quick.yaml', line: 1, key: 'version', problem: 'unknown value 2', fix: 'use 1' },
    ])
  })

  it.each([
    [
      'a skill that is not installed',
      QUICK.replace('kind: review', 'kind: review\n    skill: missing-skill'),
      {
        line: 9,
        key: 'steps.review.skill',
        problem: "skill 'missing-skill' is not installed",
        fix: "install it, or name an installed skill in 'skill'",
      },
    ],
    [
      'a generic step with no skill',
      QUICK.replace('kind: review', 'kind: generic'),
      {
        line: 7,
        key: 'steps.review',
        problem: 'a generic step has no default skill',
        fix: "add 'skill' with the skill to run",
      },
    ],
    [
      '`uses` with a skill name',
      QUICK.replace('kind: review', 'kind: review\n    uses: my-skill'),
      {
        line: 9,
        key: 'steps.review.uses',
        problem: "'uses' does not name a skill: 'my-skill'",
        fix: 'write skill: my-skill',
      },
    ],
    [
      'an input no launch argument or earlier step provides',
      'version: 1\nname: quick\nsteps:\n  review:\n    kind: review\n',
      {
        line: 4,
        key: 'steps.review',
        problem: "input 'pr' is neither a launch argument nor an output of an earlier step",
        fix: "put a step that returns 'pr' before it",
      },
    ],
    [
      'a gate key the registry does not hold',
      QUICK.replace('[quality-gate]', '[quality-gate, e2e]'),
      {
        line: 6,
        key: 'steps.implement.gates.1',
        problem: "unknown gate key 'e2e'",
        fix: 'use one of quality-gate, smoke-tests',
      },
    ],
    [
      'a gate key in a list written one item per line',
      QUICK.replace('gates: [quality-gate]', 'gates:\n      - quality-gate\n      - e2e'),
      {
        line: 8,
        key: 'steps.implement.gates.1',
        problem: "unknown gate key 'e2e'",
        fix: 'use one of quality-gate, smoke-tests',
      },
    ],
    [
      'an unsafe text nested in a list of the options',
      QUICK.replace(
        'kind: review',
        'kind: generic\n    skill: my-skill\n    with:\n      notes:\n        - fine\n        - text: "a`b"',
      ),
      {
        line: 13,
        key: 'steps.review.with.notes.1.text',
        problem: '"a`b" is not safe to hand to an agent',
        fix: 'write short plain text: no backtick, no $(, no line break',
      },
    ],
    [
      'an option the kind does not declare',
      QUICK.replace('kind: review', 'kind: review\n    with:\n      floor: Major'),
      {
        line: 10,
        key: 'steps.review.with.floor',
        problem: "unknown key 'floor'",
        fix: 'use one of classify, publication, blocking, provider',
      },
    ],
    [
      'an option text that is not safe to hand to an agent',
      QUICK.replace(
        'kind: review',
        'kind: generic\n    skill: my-skill\n    with:\n      note: "a`b"',
      ),
      {
        line: 11,
        key: 'steps.review.with.note',
        problem: '"a`b" is not safe to hand to an agent',
        fix: 'write short plain text: no backtick, no $(, no line break',
      },
    ],
  ])('refuses %s', (_name, text, expected) => {
    const { workflow, errors, warnings } = check(text)
    expect(workflow).toBeUndefined()
    expect(warnings).toEqual([])
    expect(errors).toContainEqual({ file: 'quick.yaml', ...expected })
  })

  it('names the registry as the fix when it holds no key', () => {
    const { errors } = check(QUICK, { gateKeys: [] })
    expect(errors.map(error => error.fix)).toEqual([
      "give each gate a 'Key' in the Custom Gate Registry of way-of-working.md",
    ])
  })

  it('checks gate keys only where the kind declares gates: a generic `with` is free', () => {
    const text = QUICK.replace(
      'kind: review',
      'kind: generic\n    skill: my-skill\n    with:\n      gates: [whatever]',
    )
    expect(check(text).errors).toEqual([])
  })

  it('lets a later step use an output of an earlier one', () => {
    const { errors } = check(QUICK.replace('kind: review', 'kind: generic\n    skill: my-skill'))
    expect(errors).toEqual([])
  })

  it('refuses an unmet input even when the launch provides nothing', () => {
    const { errors } = check(QUICK, { launchInputs: [] })
    expect(errors.map(error => error.problem)).toEqual([
      "input 'card' is neither a launch argument nor an output of an earlier step",
      "input 'card' is neither a launch argument nor an output of an earlier step",
    ])
  })
})

describe('review provider selector (#811 T-1, AC-2 and AC-5)', () => {
  it.each([
    { option: '', provider: undefined },
    { option: '\n    with: { provider: team-review }', provider: 'team-review' },
  ])('accepts a review with provider $provider', ({ option, provider }) => {
    const { workflow, errors } = check(`${QUICK.trimEnd()}${option}\n`)

    expect(errors).toEqual([])
    expect(workflow!.steps.find(step => step.id === 'review')?.with?.['provider']).toBe(provider)
  })

  it.each([
    ['../team-review', 'does not match'],
    ['42', 'expected string'],
  ])('rejects the invalid provider selector %s', (value, problem) => {
    const { workflow, errors } = check(`${QUICK.trimEnd()}\n    with: { provider: ${value} }\n`)

    expect(workflow).toBeUndefined()
    expect(errors).toContainEqual(
      expect.objectContaining({
        file: 'quick.yaml',
        key: 'steps.review.with.provider',
        problem: expect.stringContaining(problem),
        fix: expect.stringMatching(/^write a value/),
      }),
    )
  })
})

describe('include-limits', () => {
  const include = (name: string, target: string) => ({
    file: `${name}.yaml`,
    text: `version: 1\nname: ${name}\nsteps:\n  use: { kind: generic, uses: ${target} }\n`,
  })

  it('rejects a workflow and skill sharing an include name (AC-4)', () => {
    const result = validate(
      'version: 1\nname: root\nsteps:\n  use: { kind: generic, uses: shared }\n',
      'root.yaml',
      {
        skillExists: name => name === 'shared' || name === 'worker',
        gateKeys: [],
        launchInputs: [],
        isSafeText: () => true,
        resolveWorkflow: name =>
          name === 'shared'
            ? {
                file: 'shared.yaml',
                text: 'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: worker }\n',
              }
            : undefined,
      },
    )
    expect(result.workflow).toBeUndefined()
    expect(
      result.errors.some(
        error =>
          /shared/.test(error.problem) &&
          /rename|clash|conflict/i.test(`${error.problem} ${error.fix}`),
      ),
    ).toBe(true)
  })

  it.each([
    { target: 'one', expectedFile: 'three.yaml', diagnostic: 'include depth exceeds 3' },
    { target: 'missing', expectedFile: 'root.yaml', diagnostic: "unknown workflow 'missing'" },
  ])('rejects the invalid include chain starting with $target (AC-4)', entry => {
    const root = include('root', entry.target)
    const sources = [
      include('one', 'two'),
      include('two', 'three'),
      include('three', 'four'),
      include('four', 'worker'),
    ]
    const result = validate(root.text, root.file, {
      skillExists: name => name === 'worker',
      gateKeys: [],
      launchInputs: [],
      isSafeText: () => true,
      resolveWorkflow: name => sources.find(source => source.file === `${name}.yaml`),
    })
    expect(result.workflow).toBeUndefined()
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        file: entry.expectedFile,
        problem: expect.stringContaining(entry.diagnostic),
      }),
    )
  })
})

describe('include-loader', () => {
  it.each(['shared', 'outer'])(
    'rebases return targets in included workflow %s (#752 AC1)',
    name => {
      const sources: Record<string, string> = {
        outer: 'version: 1\nname: outer\nsteps:\n  nested: { kind: generic, uses: shared }\n',
        shared: `version: 1
name: shared
steps:
  validation: { kind: generic, skill: example }
  checks: { kind: generic, skill: example }
  align:
    kind: generic
    skill: example
    return: { step: validation, unchanged: checks, max: 2, on-max: fail }
`,
      }
      const result = validate(
        `version: 1\nname: root\nsteps:\n  use: { kind: generic, uses: ${name} }\n`,
        'root.yaml',
        {
          skillExists: skill => skill === 'example',
          gateKeys: [],
          launchInputs: [],
          isSafeText: () => true,
          resolveWorkflow: workflow =>
            sources[workflow] ? { file: `${workflow}.yaml`, text: sources[workflow]! } : undefined,
        },
      )
      const prefix = name === 'outer' ? 'use/nested' : 'use'
      expect(result.errors).toEqual([])
      expect(result.workflow?.steps.at(-1)?.return).toMatchObject({
        step: `${prefix}/validation`,
        unchanged: `${prefix}/checks`,
      })
    },
  )

  it('validates expanded steps in caller order (AC-1)', () => {
    const source = `version: 1
name: root
steps:
  before: { kind: generic, skill: example }
  shared: { kind: generic, uses: shared }
  after: { kind: generic, skill: example }
`
    const deps = {
      skillExists: (name: string) => name === 'example',
      gateKeys: [],
      launchInputs: [],
      isSafeText: () => true,
      resolveWorkflow: (name: string) =>
        name === 'shared'
          ? {
              file: 'shared.yaml',
              text: 'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: example }\n',
            }
          : undefined,
    }
    const result = validate(source, 'root.yaml', deps)
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps.map(step => step.id)).toEqual(['before', 'shared/work', 'after'])
  })

  it('rebases output references inside an include (INC-02, AC-1)', () => {
    const result = validate(
      'version: 1\nname: root\nsteps:\n  use: { kind: generic, uses: shared }\n',
      'root.yaml',
      {
        skillExists: name => name !== 'shared',
        gateKeys: [],
        launchInputs: ['card'],
        isSafeText: () => true,
        resolveWorkflow: () => ({
          file: 'shared.yaml',
          text: `version: 1
name: shared
steps:
  judge: { kind: implement }
  work: { kind: generic, skill: example, when: { output: judge.pr, is: [yes] } }
`,
        }),
      },
    )
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps[1]?.when?.output).toBe('use/judge.pr')
  })

  it('rejects conditions on include callers (INC-03, AC-1)', () => {
    const result = validate(
      'version: 1\nname: root\nsteps:\n  use: { kind: generic, uses: shared, when: { output: prior.pr, is: [yes] } }\n',
      'root.yaml',
      {
        skillExists: name => name !== 'shared',
        gateKeys: [],
        launchInputs: ['card'],
        isSafeText: () => true,
        resolveWorkflow: () => ({
          file: 'shared.yaml',
          text: 'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: example }\n',
        }),
      },
    )
    expect(
      result.errors.some(
        error => error.problem.includes('when') && error.problem.includes('include'),
      ),
    ).toBe(true)
  })

  it('rejects unknown workflow names on host steps (INC-04, AC-4)', () => {
    const result = validate(
      'version: 1\nname: root\nsteps:\n  gate: { kind: gate, uses: missing, with: { checks: [head-unchanged] } }\n',
      'root.yaml',
      {
        skillExists: () => false,
        gateKeys: [],
        launchInputs: ['card'],
        isSafeText: () => true,
        resolveWorkflow: () => undefined,
        availableWorkflows: ['shared'],
      },
    )
    expect(
      result.errors.some(
        error => error.problem.includes('missing') && error.fix.includes('shared'),
      ),
    ).toBe(true)
  })
})

describe('include-loop', () => {
  const source = (name: string, steps: string) => ({
    file: `${name}.yaml`,
    text: `version: 1\nname: ${name}\nsteps:\n${steps}\n`,
  })
  const loop = (child: string) =>
    `  rounds:\n    kind: loop\n    until: work\n    max: 2\n    on-max: fail\n    steps:\n      work: ${child}`
  const leaf = '{ kind: generic, skill: ok }'
  const include = '{ kind: generic, uses: shared }'

  function check(root: ReturnType<typeof source>, shared: ReturnType<typeof source>) {
    return validate(root.text, root.file, {
      skillExists: name => name === 'ok' || name === 'pair-process-implement',
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
      resolveWorkflow: name => (name === 'shared' ? shared : undefined),
    })
  }

  describe('include and loop nesting (#699 AC-8)', () => {
    it('expands an include inside a loop when it contains no loop', () => {
      const result = check(source('root', loop(include)), source('shared', `  task: ${leaf}`))
      expect(result.errors).toEqual([])
      expect(result.workflow?.steps[0]?.steps?.map(step => step.id)).toEqual(['work/task'])
    })

    it('allows an include to introduce a loop outside a loop', () => {
      const result = check(source('root', `  shared: ${include}`), source('shared', loop(leaf)))
      expect(result.errors).toEqual([])
      expect(result.workflow?.steps[0]?.kind).toBe('loop')
    })

    it('rejects a loop introduced inside a loop at the included source', () => {
      const result = check(source('root', loop(include)), source('shared', loop(leaf)))
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            problem: 'nested loop is not allowed',
            file: 'shared.yaml',
            line: 4,
          }),
        ]),
      )
    })

    it('locates errors in an included loop child at its source line', () => {
      const shared = source('shared', loop('{ kind: generic, skill: missing }'))
      const result = check(source('root', `  shared: ${include}`), shared)
      expect(result.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ file: 'shared.yaml', line: 10 })]),
      )
    })
  })

  it('expands nested multi-step includes in loop order and targets the final step (#699 AC-8)', () => {
    const root = source('root', loop(include))
    const shared = source('shared', `  first: ${leaf}\n  inner: { kind: generic, uses: nested }`)
    const nested = source('nested', `  one: ${leaf}\n  two: ${leaf}`)
    const result = validate(root.text, root.file, {
      skillExists: name => name === 'ok',
      gateKeys: [],
      launchInputs: [],
      isSafeText: () => true,
      resolveWorkflow: name => ({ shared, nested })[name],
    })
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps[0]?.steps?.map(step => step.id)).toEqual([
      'work/first',
      'work/inner/one',
      'work/inner/two',
    ])
    expect(result.workflow?.steps[0]?.until).toBe('work/inner/two')
  })

  it('keeps source locations distinct when loop and outer includes use the same child ID (#699 AC-8)', () => {
    const root = source('root', `  work: { kind: generic, uses: outer }\n${loop(include)}`)
    const outer = source('outer', '  task: { kind: generic, skill: missing-outer }')
    const shared = source('shared', '  task: { kind: generic, skill: missing-inner }')
    const result = validate(root.text, root.file, {
      skillExists: () => false,
      gateKeys: [],
      launchInputs: [],
      isSafeText: () => true,
      resolveWorkflow: name => ({ outer, shared })[name],
    })
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          problem: "skill 'missing-outer' is not installed",
          file: 'outer.yaml',
          line: 4,
        }),
        expect.objectContaining({
          problem: "skill 'missing-inner' is not installed",
          file: 'shared.yaml',
          line: 4,
        }),
      ]),
    )
  })

  it('binds included loop children by full address without shadowing top-level callers (INC-02)', () => {
    const root = source(
      'root',
      `  reuse: { kind: implement, uses: outer }
  after: { kind: implement, when: { output: reuse.pr, is: [1] } }
  rounds:
    kind: loop
    until: done
    max: 2
    on-max: fail
    steps:
      reuse: { kind: implement, uses: shared }
      next: { kind: implement, when: { output: rounds/reuse.pr, is: [1] } }
      done: { kind: implement }`,
    )
    const shared = source(
      'shared',
      `  build: { kind: implement }
  check: { kind: implement, when: { output: build.pr, is: [1] } }
  final: { kind: implement }`,
    )
    const outer = source('outer', '  different: { kind: implement }')
    const result = validate(root.text, root.file, {
      skillExists: name => name === 'pair-process-implement',
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
      resolveWorkflow: name => ({ outer, shared })[name],
    })
    expect(result.errors).toEqual([])
    expect(result.workflow!.steps[1]!.when!.output).toBe('reuse/different.pr')
    expect(result.workflow!.steps[2]!.steps![1]!.when!.output).toBe('rounds/reuse/build.pr')
    expect(result.workflow!.steps[2]!.steps![3]!.when!.output).toBe('rounds/reuse/final.pr')
  })

  it('validates a loop condition in an included workflow (INC-02)', () => {
    const root = source('root', '  reuse: { kind: generic, uses: shared }')
    const shared = source(
      'shared',
      `  rounds:
    kind: loop
    until: done
    max: 2
    on-max: fail
    steps:
      build: { kind: implement }
      next: { kind: implement, when: { output: rounds/build.pr, is: [1] } }
      done: { kind: implement }`,
    )
    const result = check(root, shared)
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps[0]?.steps?.[1]?.when?.output).toBe('reuse/rounds/build.pr')
  })
})

describe('include-origin', () => {
  it('reports validation errors at the included source line (AC-1)', () => {
    const result = validate(
      'version: 1\nname: root\nsteps:\n  shared: { kind: generic, uses: shared }\n',
      'root.yaml',
      {
        skillExists: () => false,
        gateKeys: [],
        launchInputs: [],
        isSafeText: () => true,
        resolveWorkflow: () => ({
          file: 'shared.yaml',
          text: 'version: 1\nname: shared\nsteps:\n  work:\n    kind: generic\n    skill: missing\n',
        }),
      },
    )
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({ file: 'shared.yaml', line: 6 })
  })
})

describe('validating a plan', () => {
  it('rejects an unknown step reference naming the location the plan carries (AC2)', () => {
    const plan: Workflow = {
      version: 1,
      name: 'quick',
      file: 'quick.yaml',
      lines: { '["steps","review","needs"]': 7 },
      steps: [
        { id: 'implement', kind: 'implement' },
        { id: 'review', kind: 'review', needs: ['ghost'] },
      ],
    }
    const { workflow, errors } = validatePlan(plan, deps)
    expect(workflow).toBeUndefined()
    expect(errors.filter(error => error.key === 'steps.review.needs')).toEqual([
      {
        file: 'quick.yaml',
        line: 7,
        key: 'steps.review.needs',
        problem: "'ghost' is not a step before this one",
        fix: 'name only earlier steps in needs',
      },
    ])
  })

  it('refuses a construct the plan cannot express as unsupported (AC3)', () => {
    const { workflow, errors } = validate(
      'version: 1\nname: quick\nsteps:\n  implement: &a\n    kind: implement\n',
      'quick.yaml',
      deps,
    )
    expect(workflow).toBeUndefined()
    expect(errors.map(error => error.problem)).toEqual([
      'unsupported construct: anchor &a is not allowed',
    ])
  })
})
