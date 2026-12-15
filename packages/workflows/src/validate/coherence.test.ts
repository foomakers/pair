import { validate, type ValidationDeps } from '.'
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

const decisionStops = 'escalate: { blocked: stop, needs-decision: stop }'
const allStops = 'escalate: { failed: stop, blocked: stop, needs-decision: stop }'

describe('#752 T-1 bounded validation return', () => {
  const workflow = (route: string) => `version: 1
name: quick
steps:
  validation: { kind: generic, skill: my-skill }
  alignment:
    kind: generic
    skill: my-skill
    return: ${route}
`

  it('accepts a bounded return to an earlier validation step', () => {
    expect(check(workflow('{ step: validation, max: 2, on-max: fail }')).errors).toEqual([])
  })

  it.each([
    ['validation', true],
    ['gate', true],
    ['before', false],
    ['alignment', false],
    ['missing', false],
  ])('checks unchanged route boundary %s (AC1)', (target, valid) => {
    const text = `version: 1
name: quick
steps:
  before: { kind: generic, skill: my-skill }
  validation: { kind: generic, skill: my-skill }
  gate: { kind: generic, skill: my-skill }
  alignment:
    kind: generic
    skill: my-skill
    return: { step: validation, max: 2, on-max: fail, unchanged: ${target} }
`
    expect(check(text).errors.length === 0).toBe(valid)
  })

  it('rejects a return on a loop child (AC1)', () => {
    const text = `version: 1
name: quick
steps:
  validation: { kind: generic, skill: my-skill }
  rounds:
    kind: loop
    until: review
    max: 2
    on-max: fail
    steps:
      review: { kind: generic, skill: my-skill, return: { step: missing, max: 1, on-max: fail } }
`
    expect(check(text).errors.length).toBeGreaterThan(0)
  })

  it('rejects a return on a loop itself (AC1, AC6)', () => {
    const text = `version: 1
name: quick
steps:
  validation: { kind: generic, skill: my-skill }
  rounds:
    kind: loop
    until: review
    max: 2
    on-max: fail
    steps:
      review: { kind: generic, skill: my-skill }
`
    expect(check(text).errors).toEqual([])
    expect(
      check(
        text.replace(
          '    kind: loop',
          '    kind: loop\n    return: { step: validation, max: 1, on-max: fail }',
        ),
      ).errors.length,
    ).toBeGreaterThan(0)
  })

  it.each([
    '{ step: missing, max: 2, on-max: fail }',
    '{ step: alignment, max: 2, on-max: fail }',
    '{ step: validation, max: 0, on-max: fail }',
    '{ step: validation, max: 2 }',
  ])('rejects an invalid return %s', route => {
    expect(check(workflow(route)).errors.length).toBeGreaterThan(0)
  })
})

describe('step context (#698 AC-5)', () => {
  const stopped = QUICK.replace('kind: implement', `kind: implement\n    ${allStops}`).replace(
    'kind: review',
    `kind: review\n    ${allStops}`,
  )

  it.each(['handoff', 'resume', 'fresh'])('validates review context %s', context => {
    const { workflow, errors, warnings } = check(
      stopped.replace('kind: review', `kind: review\n    context: ${context}`),
    )
    expect(workflow).toBeDefined()
    expect(errors).toEqual([])
    expect(warnings).toEqual(
      context === 'fresh'
        ? []
        : [
            expect.objectContaining({
              key: 'steps.review.context',
              problem: expect.stringMatching(/independen/i),
            }),
          ],
    )
  })

  it('warns when the first step requests resume', () => {
    const { workflow, errors, warnings } = check(
      stopped.replace('kind: implement', 'kind: implement\n    context: resume'),
    )
    expect(workflow).toBeDefined()
    expect(errors).toEqual([])
    expect(warnings.map(warning => warning.key)).toEqual(['steps.implement.context'])
  })

  it.each([
    ['different engines', 'codex', true, ['steps.follow-up.context']],
    ['engine without resume', 'claude', false, ['steps.follow-up.context']],
    ['same engine with resume', 'claude', true, []],
    ['unknown engine facts', undefined, undefined, []],
  ] as const)('validates resume with %s', (_name, engine, supports, warningKeys) => {
    const host = {
      ...deps,
      resume: {
        engineFor: (step: string) => (step === 'implement' ? 'claude' : engine),
        supports: () => supports,
      },
    }
    const { workflow, errors, warnings } = check(
      stopped.replace(
        'review:\n    kind: review',
        'follow-up:\n    kind: generic\n    skill: my-skill\n    context: resume',
      ),
      host,
    )
    expect(workflow).toBeDefined()
    expect(errors).toEqual([])
    expect(warnings.map(warning => warning.key)).toEqual(warningKeys)
  })

  it.each([
    {
      path: 'configured single round',
      reviewFailure: 'continue',
      fixEngine: 'codex',
      loopMax: 1,
      mismatch: true,
    },
    { path: 'unconditional fix', reviewFailure: 'continue', mismatch: true },
    { path: 'conditional fix', reviewFailure: 'continue', when: ', when: { has: [repair] }' },
    {
      path: 'early round failure',
      reviewFailure: 'continue',
      beforeFix: '      prepare: { kind: generic, skill: my-skill }\n',
    },
    { path: 'stopped review', reviewFailure: 'stop', fixEngine: 'codex', mismatch: true },
  ])('R760-07 (#698 AC-5): validates resume after $path', test => {
    const { errors, warnings } = check(
      `version: 1
name: quick
steps:
  implement: { kind: implement, ${allStops} }
  review-rounds:
    kind: loop
    until: review
    max: 3
    on-max: escalate
    steps:
      review:
        kind: review
        context: resume
        escalate: { failed: ${test.reviewFailure}, blocked: stop, needs-decision: stop }
${test.beforeFix ?? ''}      fix: { kind: fix, ${allStops}${test.when ?? ''} }
`,
      {
        resume: {
          engineFor: step => {
            if (step === 'implement') return 'claude'
            if (step === 'review-rounds/fix') return test.fixEngine ?? 'claude'
            return 'codex'
          },
          supports: () => true,
          ...('loopMax' in test && { loopMax: () => test.loopMax }),
        },
      },
    )
    expect(errors).toEqual([])
    expect(
      warnings
        .filter(warning => warning.key === 'steps.review-rounds.steps.review.context')
        .map(warning => warning.problem),
    ).toEqual([
      'non-fresh context compromises review independence',
      ...(test.mismatch ? ["engine 'codex' differs from the preceding engine"] : []),
    ])
  })

  it.each([
    { path: 'earlier step stops on failure', mismatch: true },
    { path: 'early round failure', editCanEndRound: true },
    { path: 'trailing repair after failed verification', repairEngine: 'codex' },
    { path: 'successful verification', verifyEngine: 'codex', repairEngine: 'claude' },
    {
      path: 'repair is unreachable',
      verifyFailure: 'stop',
      repairEngine: 'codex',
      mismatch: true,
    },
    {
      path: 'only success can reach a Codex summary',
      outcomes: 'ok',
      repairEngine: 'codex',
      mismatch: true,
    },
    {
      path: 'only exhaustion can reach a Claude summary',
      outcomes: 'exhausted',
      repairEngine: 'codex',
      summaryEngine: 'claude',
      mismatch: true,
    },
    {
      path: 'success can resume Claude',
      outcomes: 'ok',
      repairEngine: 'codex',
      summaryEngine: 'claude',
    },
    { path: 'exhaustion can resume Codex', outcomes: 'exhausted', repairEngine: 'codex' },
    {
      path: 'child success leaves only a Claude predecessor',
      output: 'rounds/verify.status',
      outcomes: 'ok',
      repairEngine: 'codex',
      mismatch: true,
    },
    {
      path: 'child repair success excludes both verification success and an early failure',
      output: 'rounds/repair.status',
      outcomes: 'ok',
      repairEngine: 'codex',
      summaryEngine: 'claude',
      editCanEndRound: true,
      mismatch: true,
    },
    {
      path: 'child verification success can resume Claude',
      output: 'rounds/verify.status',
      outcomes: 'ok',
      repairEngine: 'codex',
      summaryEngine: 'claude',
    },
    {
      path: 'child repair success can resume Codex',
      output: 'rounds/repair.status',
      outcomes: 'ok',
      repairEngine: 'codex',
    },
    {
      path: 'failed child can only reach its early round exit',
      output: 'rounds/edit.status',
      outcomes: 'failed',
      editCanEndRound: true,
      editEngine: 'claude',
      repairEngine: 'codex',
      mismatch: true,
    },
    {
      path: 'failed or stopped blocked child leaves only its early exit',
      output: 'rounds/edit.status',
      outcomes: 'failed, blocked',
      editCanEndRound: true,
      editEngine: 'claude',
      repairEngine: 'codex',
      mismatch: true,
    },
    {
      path: 'continued blocked child can reach repair',
      output: 'rounds/edit.status',
      outcomes: 'failed, blocked',
      editCanEndRound: true,
      editBlockedContinues: true,
      editEngine: 'claude',
      repairEngine: 'codex',
    },
    {
      path: 'both exits differ from Pi',
      outcomes: 'ok, exhausted',
      repairEngine: 'codex',
      summaryEngine: 'pi',
      mismatch: true,
    },
    {
      path: 'an intervening step only runs on the excluded exit',
      outcomes: 'exhausted',
      repairEngine: 'codex',
      summaryEngine: 'claude',
      beforeSummary: 'ok',
      mismatch: true,
    },
  ])('R760-08 (#698 AC-5): validates post-loop resume when $path', test => {
    const repair = test.repairEngine
      ? `      repair: { kind: generic, skill: my-skill, ${allStops} }\n`
      : ''
    const when = (outcomes: string, output = 'rounds.status') =>
      `, when: { output: ${output}, is: [${outcomes}] }`
    const beforeSummary = test.beforeSummary
      ? `  notify: { kind: generic, skill: my-skill, ${allStops}${when(test.beforeSummary)} }\n`
      : ''
    const summaryEngine = test.summaryEngine ?? 'codex'
    const { errors, warnings } = check(
      `version: 1
name: quick
steps:
  rounds:
    kind: loop
    until: verify
    max: 3
    escalate: { exhausted: continue }
    steps:
      edit: { kind: generic, skill: my-skill, ${test.editBlockedContinues ? 'escalate: { blocked: continue, needs-decision: stop }' : test.editCanEndRound ? decisionStops : allStops} }
      verify:
        kind: generic
        skill: my-skill
        escalate: { failed: ${test.verifyFailure ?? 'continue'}, blocked: stop, needs-decision: stop }
${repair}${beforeSummary}  summary: { kind: generic, skill: my-skill, context: resume, ${allStops}${test.outcomes ? when(test.outcomes, test.output) : ''} }
`,
      {
        resume: {
          engineFor: step => {
            if (step === 'rounds/edit') return test.editEngine ?? 'codex'
            if (step === 'rounds/verify') return test.verifyEngine ?? 'claude'
            if (step === 'rounds/repair') return test.repairEngine
            if (step === 'summary' || step === 'notify') return summaryEngine
            return 'codex'
          },
          supports: () => true,
        },
      },
    )
    expect(errors).toEqual([])
    const contextWarnings = warnings.filter(({ key }) => key.endsWith('.context'))
    expect(contextWarnings.map(({ key, problem }) => [key, problem])).toEqual(
      test.mismatch
        ? [['steps.summary.context', `engine '${summaryEngine}' differs from the preceding engine`]]
        : [],
    )
  })
})

describe('#703 T-2: each cards', () => {
  const producer = '  discover: { kind: brainstorm }\n'
  const consumer = '  refine: { kind: generic, skill: my-skill, each: cards }\n'
  const workflow = (steps: string) => `version: 1\nname: quick\nsteps:\n${steps}`
  const withBrainstorm = {
    skillExists: (name: string) => ['pair-process-brainstorm', 'my-skill'].includes(name),
  }

  it('accepts and preserves each cards after a cards producer (AC-4)', () => {
    const { workflow: parsed, errors } = check(workflow(producer + consumer), withBrainstorm)
    expect(errors).toEqual([])
    expect(parsed?.steps[1]).toMatchObject({ id: 'refine', each: 'cards' })
  })

  it.each([
    ['no producer', consumer],
    ['a later producer', consumer + producer],
  ])('refuses each cards with %s and names the step (AC-8)', (_case, steps) => {
    const { errors } = check(workflow(steps), withBrainstorm)
    expect(errors).toContainEqual(
      expect.objectContaining({
        key: 'steps.refine.each',
        problem: expect.stringMatching(
          /cards.*(earlier|previous|preced|prior)|(earlier|previous|preced|prior).*cards/i,
        ),
      }),
    )
  })

  it('refuses each cards inside a loop and names the step (AC-8)', () => {
    const loop = `  rounds:
    kind: loop
    until: refine
    max: 2
    on-max: escalate
    steps:
      refine: { kind: generic, skill: my-skill, each: cards }
`
    const { errors } = check(workflow(producer + loop), withBrainstorm)
    expect(errors).toContainEqual(
      expect.objectContaining({
        key: 'steps.rounds.steps.refine.each',
        problem: expect.stringMatching(/loop/i),
      }),
    )
  })

  it('refuses other each values (A-1)', () => {
    const { errors } = check(
      workflow(producer + consumer.replace('each: cards', 'each: stories')),
      withBrainstorm,
    )
    expect(errors).toContainEqual(expect.objectContaining({ key: 'steps.refine.each' }))
  })
})

const SCAN = `  scan:
    kind: generic
    skill: my-skill
    outputs:
      severity: [low, high]
      meta:
        type: object
        required: [count]
        properties:
          count: { type: integer }
          tag: { type: string }
`

const checkSteps = (steps: string) =>
  validate(`version: 1\nname: wf\nsteps:\n${steps}`, 'wf.yaml', deps)
const act = (declaration: string) =>
  checkSteps(`${SCAN}  act:\n    kind: generic\n    skill: my-skill\n${declaration}`)

describe('#837 step inputs and outputs: declaration (AC-1, AC-7)', () => {
  it('normalizes shorthand to a JSON Schema whose fields are required, lists to enum', () => {
    const { workflow, errors } = checkSteps(
      '  scan:\n    kind: generic\n    skill: my-skill\n    outputs: { severity: [low, high], count: integer, ok: boolean }\n',
    )
    expect(errors).toEqual([])
    expect(workflow?.steps[0]?.outputs).toEqual({
      type: 'object',
      properties: {
        severity: { enum: ['low', 'high'] },
        count: { type: 'integer' },
        ok: { type: 'boolean' },
      },
      required: ['severity', 'count', 'ok'],
    })
  })

  it.each([
    ['an unknown type', 'outputs: { x: number }', '"number" is not a type'],
    ['an empty enum', 'outputs: { x: [] }', 'enum is empty'],
    ['a mixed enum', 'outputs: { x: [a, 1] }', 'enum mixes types'],
    [
      'a keyword outside the subset',
      'outputs: { type: object, properties: { x: { type: string, format: date } } }',
      "keyword 'format' is not supported",
    ],
    [
      'a duplicate required name',
      'outputs: { type: object, required: [x, x], properties: { x: { type: string } } }',
      "duplicate name 'x'",
    ],
  ])('refuses %s with file, line, key and fix', (_name, declaration, problem) => {
    const { errors } = checkSteps(
      `  scan:\n    kind: generic\n    skill: my-skill\n    ${declaration}\n`,
    )
    expect(errors).toEqual([
      expect.objectContaining({
        file: 'wf.yaml',
        line: expect.any(Number),
        key: expect.stringContaining('steps.scan.outputs'),
        problem: expect.stringContaining(problem),
        fix: expect.any(String),
      }),
    ])
  })

  it('refuses outputs on a loop', () => {
    const { errors } = checkSteps(
      '  scan: { kind: generic, skill: my-skill }\n  each:\n    kind: loop\n    until: scan\n    max: 2\n    on-max: fail\n    outputs: { x: string }\n    steps:\n      scan: { kind: generic, skill: my-skill }\n',
    )
    expect(errors.map(one => one.problem)).toContain('outputs is not allowed on a loop')
  })
})

describe('#837 step inputs: references (AC-2, AC-3)', () => {
  it.each([
    ['a declared field', '    inputs: { scan.severity: string }'],
    ['an optional nested field', '    inputs: { scan.meta.tag: string }'],
    ['a required nested field', '    inputs: { scan.meta.count: integer }'],
    ['a launch argument', '    inputs: { card: string }'],
    ['an enum of the producer', '    inputs: { scan.severity: [low, high] }'],
  ])('accepts %s', (_name, declaration) => {
    expect(act(declaration).errors).toEqual([])
  })

  it.each([
    ['an unknown step', 'inputs: { ghost.x: string }', "'ghost' is not a step before this one"],
    ['an unknown field', 'inputs: { scan.nope: string }', "no field 'nope'"],
    [
      'a type mismatch',
      'inputs: { scan.meta.count: string }',
      'returns meta.count as integer, expected string',
    ],
    [
      'a non-object traversal',
      'inputs: { scan.severity.x: string }',
      "'severity' is not an object",
    ],
    ['an unknown launch argument', 'inputs: { pr: integer }', 'neither a launch argument'],
  ])('refuses %s naming step and key', (_name, declaration, problem) => {
    expect(act(`    ${declaration}`).errors).toEqual([
      expect.objectContaining({
        key: expect.stringMatching(/^steps\.act\.inputs\./),
        problem: expect.stringContaining(problem),
        fix: expect.any(String),
      }),
    ])
  })
})

describe('#837 step outputs: extend the kind (AC-4)', () => {
  it.each([
    ['a kind field', 'result', "collides with the 'result' output of kind 'generic'"],
    ['a common field', 'status', "collides with the common result field 'status'"],
  ])('refuses an output equal to %s, naming both', (_name, field, problem) => {
    const { errors } = checkSteps(
      `  scan:\n    kind: generic\n    skill: my-skill\n    outputs: { ${field}: string }\n`,
    )
    expect(errors).toEqual([
      expect.objectContaining({
        key: `steps.scan.outputs.${field}`,
        problem: expect.stringContaining(`output '${field}' ${problem}`),
      }),
    ])
  })

  it('lets `when.output` read a declared output', () => {
    const when = '    when: { output: scan.severity, is: [high] }\n'
    expect(act(when).errors).toEqual([])
  })
})
