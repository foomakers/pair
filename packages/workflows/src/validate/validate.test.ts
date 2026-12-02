import { validate, type ValidationDeps } from '.'
import { kindByName } from '../kinds'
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

describe('#728 T-1: kind outputs', () => {
  it.each([
    [
      'status',
      [
        expect.objectContaining({
          problem: expect.stringMatching(/status.*reserved|reserved.*status/i),
        }),
      ],
    ],
    ['outcome', []],
  ] as const)('validates the kind output name %s', (output, expected) => {
    const { generic } = kindByName
    Object.assign(kindByName, {
      generic: {
        ...generic,
        outputs: { type: 'object', properties: { [output]: { type: 'string' } } },
      },
    })
    try {
      const { errors } = check(
        'version: 1\nname: quick\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
      )
      expect(errors).toEqual(expected)
    } finally {
      Object.assign(kindByName, { generic })
    }
  })
})

describe('loop validation (#670 AC-7)', () => {
  const loop = `version: 1
name: quick
steps:
  rounds:
    kind: loop
    until: review
    max: 2
    on-max: escalate
    steps:
      review: { kind: generic, skill: my-skill }
      fix: { kind: generic, skill: my-skill }
`

  it('does not expose outputs of children skipped on loop exit (#670-loop-outputs)', () => {
    const text = `version: 1
name: quick
steps:
  rounds:
    kind: loop
    until: first
    max: 2
    on-max: escalate
    steps:
      first: { kind: generic, skill: my-skill }
      review: { kind: review }
  fix: { kind: fix }
`
    const errors = check(text, { launchInputs: ['card', 'pr', 'head'] }).errors
    expect(errors.some(error => error.problem.includes("input 'findings'"))).toBe(true)
  })

  it.each([
    ['review:', 'steps.rounds.steps.review'],
    ['review: { kind: typo }', 'steps.rounds.steps.review.kind'],
  ])('diagnoses malformed child %s (#670-child-validation)', (child, key) => {
    const result = check(loop.replace('review: { kind: generic, skill: my-skill }', child))
    expect(
      result.errors.some(
        error => error.file === 'quick.yaml' && error.line > 0 && error.key === key,
      ),
    ).toBe(true)
  })

  it('accepts a bounded loop', () => {
    expect(check(loop).errors).toEqual([])
  })

  it.each([
    ['an explicit exhaustion rule', 'escalate: { exhausted: continue }'],
    ['matching rules', 'on-max: escalate\n    escalate: { exhausted: stop }'],
  ])('accepts %s (#728 AC 9–10)', (_name, rules) => {
    expect(check(loop.replace('on-max: escalate', rules)).errors).toEqual([])
  })

  it('reports the conflicting exhaustion rule with its line and fix (#728 AC 10)', () => {
    const text = loop.replace(
      '    on-max: escalate',
      '    on-max: escalate\n    escalate:\n      exhausted: continue',
    )
    expect(check(text).errors).toEqual([
      {
        file: 'quick.yaml',
        line: 10,
        key: 'steps.rounds.escalate.exhausted',
        problem: expect.stringMatching(/conflict.*on-max|on-max.*conflict/i),
        fix: expect.stringMatching(/on-max|escalate/),
      },
    ])
  })

  it('rejects a child outcome as an escalation rule on the loop itself (#728 T-5)', () => {
    const text = loop.replace('max: 2', 'max: 2\n    escalate:\n      failed: stop')
    expect(check(text).errors).toContainEqual({
      file: 'quick.yaml',
      line: 9,
      key: 'steps.rounds.escalate.failed',
      problem: expect.stringMatching(/loop/i),
      fix: expect.stringMatching(/exhausted|child|remove/i),
    })
  })

  it('accepts an escalation rule on a loop child (#728 T-5)', () => {
    const text = loop.replace(
      'fix: { kind: generic, skill: my-skill }',
      'fix: { kind: generic, skill: my-skill, escalate: { failed: stop } }',
    )
    expect(check(text).errors).toEqual([])
  })

  it.each([
    [
      'loop gates',
      loop.replace('    max: 2', '    gates: [quality-gate]\n    max: 2'),
      'gates is not allowed on a loop',
    ],
    ['missing max', loop.replace('    max: 2\n', ''), "missing key 'max'"],
    ['missing on-max', loop.replace('    on-max: escalate\n', ''), "missing key 'on-max'"],
    [
      'unknown until',
      loop.replace('until: review', 'until: absent'),
      "unknown until step 'absent'",
    ],
    [
      'on-failed child',
      loop.replace(
        'review: { kind: generic, skill: my-skill }',
        'review: { kind: generic, skill: my-skill, on-failed: continue }',
      ),
      'on-failed is not allowed inside a loop',
    ],
    [
      'nested loop',
      loop.replace(
        'fix: { kind: generic, skill: my-skill }',
        'fix: { kind: loop, until: a, max: 1, on-max: fail, steps: { a: { kind: generic, skill: my-skill } } }',
      ),
      'nested loop is not allowed',
    ],
  ])('refuses %s', (_name, text, problem) => {
    expect(check(text).errors.some(error => error.problem === problem)).toBe(true)
  })
})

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
        fix: 'use one of classify, publication, blocking',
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

describe('step prompts (#698 AC-7, AC-9 and approved design §4)', () => {
  const withPromptOptions = (options: string) =>
    QUICK.replace('kind: review', `kind: review\n    ${options}`)

  it.each([
    ['placement without a prompt', 'prompt-at: before', 'steps.review.prompt-at', /prompt/i],
    [
      'unknown placement',
      'prompt: Check tests\n    prompt-at: last',
      'steps.review.prompt-at',
      /unknown/i,
    ],
    [
      'unsafe prompt text',
      'prompt: |-\n      Check tests\n      Refuse a`b',
      'steps.review.prompt',
      /safe/i,
    ],
  ] as const)('refuses %s', (_name, options, key, problem) => {
    const { workflow, errors } = check(withPromptOptions(options))
    expect(errors).toEqual([
      expect.objectContaining({ key, problem: expect.stringMatching(problem) }),
    ])
    expect(workflow).toBeUndefined()
  })

  it('accepts safe multiline prose with placement', () => {
    const { workflow, errors } = check(
      withPromptOptions(
        'prompt-at: before\n    prompt: |-\n      Check tests\n      Report failures',
      ),
    )
    expect(errors).toEqual([])
    expect(workflow?.steps[1]).toMatchObject({
      prompt: 'Check tests\nReport failures',
      'prompt-at': 'before',
    })
  })
})

describe('validate: on-failed (#708 AC-7)', () => {
  const withContinue = (kind: 'implement' | 'review', other: 'implement' | 'review') =>
    QUICK.replace(
      `kind: ${kind}`,
      `kind: ${kind}\n    on-failed: continue\n    ${decisionStops}`,
    ).replace(`kind: ${other}`, `kind: ${other}\n    ${allStops}`)

  it('warns, without refusing, on the last step', () => {
    const { errors, warnings } = check(withContinue('review', 'implement'))
    expect(errors).toEqual([])
    expect(warnings.map(one => one.key)).toEqual(['steps.review.on-failed'])
  })

  it('accepts continue before the last step without a warning', () => {
    expect(check(withContinue('implement', 'review')).warnings).toEqual([])
  })

  it('refuses any other value', () => {
    const { errors } = check(QUICK.replace('kind: review', 'kind: review\n    on-failed: retry'))
    expect(errors.map(one => one.key)).toEqual(['steps.review.on-failed'])
  })
})

describe('validate: escalate and on-failed (#728 AC 10)', () => {
  const onFailed = (rules: string) =>
    QUICK.replace(
      'kind: implement',
      `kind: implement\n    on-failed: continue\n    escalate:\n${rules}`,
    )

  it.each([
    ['the same outcome', '      failed: continue'],
    ['a different status', '      blocked: stop'],
  ])('accepts a rule for %s alongside the shorthand', (_name, rule) => {
    expect(check(onFailed(rule)).errors).toEqual([])
  })

  it('reports the conflicting failed rule with its line and fix', () => {
    expect(check(onFailed('      failed: stop')).errors).toEqual([
      {
        file: 'quick.yaml',
        line: 8,
        key: 'steps.implement.escalate.failed',
        problem: expect.stringMatching(/conflict.*on-failed|on-failed.*conflict/i),
        fix: expect.stringMatching(/on-failed|escalate/),
      },
    ])
  })
})

describe('invalid escalation and jump rules (#728 AC-16)', () => {
  it.each([
    ['escalate: { needs-human: stop }', 'steps.implement.escalate.needs-human'],
    ['escalate: { failed: retry }', 'steps.implement.escalate.failed'],
    ['escalate: { failed: { do: goto } }', 'steps.implement.escalate.failed.do'],
    ['goto: review', 'steps.implement.goto'],
  ])('refuses %s', (rule, key) => {
    const result = check(QUICK.replace('    kind: implement', `    kind: implement\n    ${rule}`))
    expect(result.workflow).toBeUndefined()
    expect(result.errors).toContainEqual(expect.objectContaining({ key }))
  })
})

it.each([
  { step: 'implement', valid: true },
  { step: 'review', valid: false },
  { step: 'missing', valid: false },
])('validates that a resume route names an earlier step ($step, #726)', ({ step, valid }) => {
  const { errors } = check(QUICK + `    on-resume: { reason: head-moved, step: ${step} }\n`)
  expect(errors.map(error => error.key)).toEqual(valid ? [] : ['steps.review.on-resume.step'])
})

describe('#704 AC-6: agent execution options', () => {
  function errors(kind: string, options: string) {
    return check(
      `version: 1
name: quick
steps:
  work: { kind: ${kind}, ${options} }
`,
      { launchInputs: ['card', 'pr', 'head', 'reviewedHead', 'gatedHead'] },
    ).errors
  }

  it('accepts an agent timeout and zero retries', () => {
    expect(errors('implement', 'timeout-minutes: 2, retries: 0')).toEqual([])
  })

  it.each([
    ['retries', -1],
    ['retries', 1.5],
    ['timeout-minutes', 0],
    ['timeout-minutes', 1.5],
    ['timeout-minutes', 35_792],
  ])('rejects %s: %s', (key, value) => {
    expect(errors('implement', `${key}: ${value}`)).toContainEqual(
      expect.objectContaining({ key: `steps.work.${key}` }),
    )
  })

  it.each(['gate', 'merge', 'approval'])('rejects agent options on %s', kind => {
    const options = kind === 'gate' ? 'with: { checks: [ci-green] }, ' : ''
    expect(errors(kind, options + 'timeout-minutes: 2, retries: 1')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'steps.work.timeout-minutes' }),
        expect.objectContaining({ key: 'steps.work.retries' }),
      ]),
    )
  })
})

// #752 AC3: the dispatched alignment result must be available to workflow routing.
it('validates routing on the alignment outcome', () => {
  const result = check(`version: 1
name: quick
steps:
  align: { kind: generic, skill: my-skill }
  next:
    kind: generic
    skill: my-skill
    when: { output: align.result, is: [updated] }
`)
  expect(result.errors).toEqual([])
})

describe('supervisor validation (#737 AC-1)', () => {
  const supervisor = (uses: string) =>
    `${QUICK}\nsupervisor: { uses: ${uses}, mode: on-demand, on: [blocked] }\n`
  const resolveWorkflow: NonNullable<ValidationDeps['resolveWorkflow']> = name =>
    name === 'supervisor'
      ? {
          file: 'supervisor.yaml',
          text: 'version: 1\nname: supervisor\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
        }
      : undefined

  it('accepts an existing workflow and a workflow without a supervisor', () => {
    expect(check(supervisor('supervisor'), { resolveWorkflow }).errors).toEqual([])
    expect(check(QUICK, { resolveWorkflow }).errors).toEqual([])
  })

  it('rejects a supervisor that does not name a workflow', () => {
    const { workflow, errors } = check(supervisor('my-skill'), { resolveWorkflow })
    expect(workflow).toBeUndefined()
    expect(errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'supervisor.uses' })]),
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

describe('index', () => {
  describe('gate-entries', () => {
    const deps: ValidationDeps = {
      skillExists: () => true,
      gateKeys: ['quality-gate'],
      gateTargets: ['pr'],
      launchInputs: ['card'],
      isSafeText: () => true,
    }
    const problems = (gates: string) =>
      validate(
        `version: 1\nname: q\nsteps:\n  g: { kind: gate, with: { gates: [${gates}] } }\n`,
        'q.yaml',
        deps,
      ).errors.map(e => e.problem)

    describe('gate entries', () => {
      it('accepts a key, a known target and a command', () => {
        expect(problems("quality-gate, 'target:pr', 'command:pnpm lint'")).toEqual([])
      })
      it.each([
        ["'target:nope'", "unknown gate target 'nope'"],
        ["'command:'", 'an empty gate command'],
      ])('refuses %s', (entry, problem) => {
        expect(problems(entry)).toEqual([problem])
      })
    })

    describe('gates as a step attribute (#729 AC-7)', () => {
      const at = (step: string) =>
        validate(`version: 1\nname: q\nsteps:\n  s: ${step}\n`, 'q.yaml', deps).errors.map(
          e => `${e.key}: ${e.problem}`,
        )
      it('accepts entries on any kind, and a gate with only `gates`', () => {
        expect(at("{ kind: implement, gates: ['target:pr', quality-gate, 'command:x'] }")).toEqual(
          [],
        )
        expect(at("{ kind: gate, gates: ['target:pr'] }")).toEqual([])
      })
      it('refuses an unknown entry where it is written', () => {
        expect(at("{ kind: implement, gates: ['target:nope'] }")).toEqual([
          "steps.s.gates.0: unknown gate target 'nope'",
        ])
      })
      it('no longer takes `with.gates` on implement and fix', () => {
        expect(at('{ kind: implement, with: { gates: [quality-gate] } }')[0]).toContain(
          "unknown key 'gates'",
        )
      })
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
              sources[workflow]
                ? { file: `${workflow}.yaml`, text: sources[workflow]! }
                : undefined,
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
      expect(result.workflow?.steps.map(step => step.id)).toEqual([
        'before',
        'shared/work',
        'after',
      ])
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

  describe('needs', () => {
    const deps: ValidationDeps = {
      skillExists: () => true,
      gateKeys: ['quality-gate'],
      launchInputs: ['card'],
      isSafeText: () => true,
    }
    const wf = (steps: string) => `version: 1\nname: fan\nsteps:\n${steps}`
    const problems = (steps: string) =>
      validate(wf(steps), 'fan.yaml', deps).errors.map(error => error.problem)

    const IMPLEMENT = '  implement: { kind: implement }\n'
    const TWO_REVIEWERS = `${IMPLEMENT}  review-a: { kind: review, needs: [implement] }
  review-b: { kind: review, needs: [implement] }
`

    describe('#705 AC-7 refusals of needs', () => {
      it('accepts two read-only reviewers that feed a join', () => {
        expect(
          validate(
            wf(`${TWO_REVIEWERS}  fix: { kind: fix, needs: [review-a, review-b] }\n`),
            'fan.yaml',
            deps,
          ).errors,
        ).toEqual([])
      })

      it.each([
        ['an unknown step', 'review: { kind: review, needs: [nope] }', "'nope'"],
        [
          'a later step',
          'review: { kind: review, needs: [later] }\n  later: { kind: review }',
          "'later'",
        ],
        ['itself', 'review: { kind: review, needs: [review] }', "'review'"],
      ])('refuses needs naming %s', (_name, step, id) => {
        expect(problems(`${IMPLEMENT}  ${step}\n`)).toEqual(
          expect.arrayContaining([expect.stringContaining(id)]),
        )
      })

      it('refuses needs inside a loop body', () => {
        expect(
          problems(
            `${IMPLEMENT}  rounds:\n    kind: loop\n    until: fix\n    max: 2\n    on-max: escalate\n    steps:\n      fix: { kind: fix, needs: [implement] }\n`,
          ),
        ).toEqual(expect.arrayContaining([expect.stringMatching(/needs.*loop/)]))
      })

      it('refuses two unordered steps where either writes the worktree', () => {
        expect(
          problems(
            `  implement-a: { kind: implement }\n  implement-b: { kind: implement, needs: [] }\n`,
          ),
        ).toEqual(
          expect.arrayContaining([expect.stringMatching(/implement-a.*implement-b.*worktree/)]),
        )
      })

      it('refuses an unordered gate next to a reviewer', () => {
        expect(
          problems(
            `${IMPLEMENT}  review: { kind: review, needs: [implement] }\n  check: { kind: gate, needs: [implement], with: { gates: [quality-gate] } }\n`,
          ),
        ).toEqual(expect.arrayContaining([expect.stringMatching(/review.*check.*worktree/)]))
      })

      it('refuses two unordered reviewers that set different board states', () => {
        expect(
          problems(
            `${IMPLEMENT}  review-a: { kind: review, needs: [implement], state: Ready }\n  review-b: { kind: review, needs: [implement], state: Done }\n`,
          ),
        ).toEqual(
          expect.arrayContaining([expect.stringMatching(/review-a.*review-b.*board state/)]),
        )
      })

      it('refuses when.output naming a step the step does not need', () => {
        expect(
          problems(
            `${IMPLEMENT}  review-a: { kind: review, needs: [implement] }\n  fix: { kind: fix, needs: [implement], when: { output: review-a.verdict, is: [approved] } }\n`,
          ),
        ).toEqual(expect.arrayContaining([expect.stringMatching(/review-a.*not needed/)]))
      })
    })

    describe('#705 AC-1 linear workflows are unchanged', () => {
      it('accepts a workflow with no needs and reports no needs problem', () => {
        expect(problems(`${TWO_REVIEWERS.replace(/, needs: \[implement\]/g, '')}`)).toEqual(
          expect.not.arrayContaining([expect.stringMatching(/worktree/)]),
        )
      })
    })
  })

  describe('when-gates', () => {
    const deps: ValidationDeps = {
      skillExists: name =>
        ['pair-process-implement', 'pair-process-review', 'pair-process-fix'].includes(name),
      gateKeys: ['quality-gate'],
      launchInputs: ['card'],
      isSafeText: () => true,
    }
    const wf = (steps: string) => `version: 1\nname: quick\nsteps:\n${steps}`
    const check = (steps: string) => validate(wf(steps), 'quick.yaml', deps)
    const problems = (steps: string) => check(steps).errors.map(e => e.problem)
    const warned = (steps: string) => check(steps).warnings.map(e => e.problem)
    const allStops = 'failed: stop, blocked: stop, needs-decision: stop'
    const approval =
      '  approve: { kind: approval, escalate: { failed: stop, needs-decision: stop } }\n'
    const FULL = `  implement: { kind: implement, escalate: { ${allStops} } }
  review: { kind: review, escalate: { ${allStops} } }
  checks: { kind: gate, with: { checks: [head-unchanged] } }
${approval}  merge: { kind: merge }
`

    describe('host kinds validate without a skill (#680 AC-1, AC-3, AC-5)', () => {
      it('accepts the delivery shape with no errors and no warnings', () => {
        expect(check(FULL)).toMatchObject({ errors: [], warnings: [] })
      })
      it('refuses a gate with neither gates nor checks', () => {
        expect(problems('  g: { kind: gate }\n')).toEqual(['a gate has neither gates nor checks'])
      })
      it('refuses an unknown registry key and an unknown check', () => {
        expect(problems('  g: { kind: gate, with: { gates: [nope] } }\n')).toEqual([
          "unknown gate key 'nope'",
        ])
        expect(problems('  g: { kind: gate, with: { checks: [lucky] } }\n')[0]).toContain('lucky')
      })
    })

    describe('merge warnings (#680 AC-7)', () => {
      it('warns on each missing guard and never refuses', () => {
        const result = check(
          `  implement: { kind: implement, escalate: { ${allStops} } }\n  merge: { kind: merge }\n`,
        )
        expect(result.errors).toEqual([])
        expect(result.workflow).toBeDefined()
        expect(result.warnings.map(w => w.problem)).toEqual([
          'merge has no approval step',
          'merge has no review after the last code-changing step',
          "merge has no gate with the 'head-unchanged' check",
        ])
      })
      it.each([false, true])('checks a review loop followed by a fix (%s)', laterFix => {
        const loop = `  rounds:
    kind: loop
    until: review
    max: 3
    on-max: escalate
    steps:
      review: { kind: review, escalate: { failed: continue } }
      fix: { kind: fix }
`
        const steps = FULL.replace(
          '  review: { kind: review, escalate: { ' + allStops + ' } }\n',
          loop,
        )
        const candidate = laterFix
          ? steps.replace('  checks:', '  last-fix: { kind: fix }\n  checks:')
          : steps
        expect(problems(candidate)).toEqual([])
        expect(warned(candidate).filter(problem => problem.startsWith('merge has'))).toEqual(
          laterFix ? ['merge has no review after the last code-changing step'] : [],
        )
      })
      it('a review before the last fix does not count', () => {
        expect(
          warned(
            FULL.replace('  checks', `  fix: { kind: fix, escalate: { ${allStops} } }\n  checks`),
          ),
        ).toEqual(['merge has no review after the last code-changing step'])
      })
    })

    describe('when validation (#680 AC-6, AC-9)', () => {
      const rounds = (child: string) => `  rounds:
    kind: loop
    until: review
    max: 2
    on-max: fail
    steps:
      review: { kind: review${child} }
      fix: { kind: fix }
`
      it('refuses when on the until step of a loop', () => {
        expect(
          problems('  implement: { kind: implement }\n' + rounds(', when: { has: [a] }')),
        ).toContain("when is not allowed on the until step 'review'")
      })
      it('refuses when on a loop', () => {
        expect(
          problems(
            '  implement: { kind: implement }\n' +
              rounds('').replace('kind: loop', 'kind: loop\n    when: { has: [a] }'),
          ),
        ).toEqual(['when is not allowed on a loop'])
      })
      it.each([
        ['unknown step', 'ghost.verdict', "'ghost' is not a step before this one"],
        ['later step', 'merge.merged', "'merge' is not a step before this one"],
        ['unknown output', 'review.nothing', "step 'review' has no output 'nothing'"],
        [
          'unknown status producer (#728 AC-16)',
          'ghost.status',
          "'ghost' is not a step before this one",
        ],
        [
          'later status producer (#728 AC-16)',
          'merge.status',
          "'merge' is not a step before this one",
        ],
      ])('refuses an output on %s', (_, output, problem) => {
        const steps = `  implement: { kind: implement }
  review: { kind: review }
  fix: { kind: fix, when: { output: ${output}, is: [x] } }
  merge: { kind: merge }
`
        expect(problems(steps)).toContain(problem)
      })
      it('accepts an output of an earlier step and a loop child address', () => {
        expect(
          problems(`  implement: { kind: implement }
  review: { kind: review }
  fix: { kind: fix, when: { output: review.verdict, is: [changes-requested] } }
`),
        ).toEqual([])
      })
      it('accepts the status of an earlier step (#728 AC-11)', () => {
        expect(
          problems(`  implement: { kind: implement, on-failed: continue }
  retry: { kind: implement, when: { output: implement.status, is: [failed] } }
`),
        ).toEqual([])
      })
      it.each([
        [
          '      retry: { kind: implement, when: { output: rounds.status, is: [exhausted] } }\n',
          ["'rounds' is not a step before this one"],
        ],
        ['  retry: { kind: implement, when: { output: rounds.status, is: [exhausted] } }\n', []],
      ])(
        'allows the loop status only after the loop (#728 AC-14, AC-16): %s',
        (retry, expected) => {
          expect(problems('  implement: { kind: implement }\n' + rounds('') + retry)).toEqual(
            expected,
          )
        },
      )
      it('wants output and is together', () => {
        expect(
          problems(
            '  implement: { kind: implement }\n  review: { kind: review, when: { output: implement.pr } }\n',
          ),
        ).toEqual(["'output' and 'is' go together"])
      })
      it('refuses a later step that needs an output only a skippable step produces', () => {
        const steps = `  implement: { kind: implement, when: { has: [x] } }
  review: { kind: review }
`
        expect(problems(steps)).toContain(
          "input 'pr' is only produced by a step with 'when', which may be skipped",
        )
      })
    })

    describe('risk condition warnings (#713 AC-5)', () => {
      const validateRisk = (steps: string) =>
        validate(wf(steps), 'quick.yaml', {
          ...deps,
          skillExists: () => true,
          launchInputs: ['card', 'pr', 'head'],
        })
      const condition = (operator: string, label = 'risk:red') =>
        `  guarded: { kind: gate, with: { checks: [head-unchanged] }, when: { ${operator}: [${label}] } }\n`
      const classifier = (kind: string, option = '') =>
        `  classifier: { kind: ${kind}${option}, escalate: { ${allStops} } }\n`

      it.each(['has', 'lacks'])(
        'warns without an earlier classifier for %s, without blocking',
        operator => {
          const result = validateRisk(condition(operator))
          expect(result.errors).toEqual([])
          expect(result.workflow).toBeDefined()
          expect(result.warnings).toContainEqual(
            expect.objectContaining({
              key: 'steps.guarded.when',
              problem: expect.stringMatching(/risk|classif/i),
            }),
          )
        },
      )

      it.each(['review', 'refine-story'])('warns when earlier %s disables classification', kind => {
        const result = validateRisk(
          classifier(kind, ', with: { classify: false }') + condition('has'),
        )
        expect(result.errors).toEqual([])
        expect(result.warnings).toContainEqual(
          expect.objectContaining({
            key: 'steps.guarded.when',
            problem: expect.stringMatching(/risk|classif/i),
          }),
        )
      })

      it('warns when a classifier only appears later', () => {
        const result = validateRisk(condition('lacks') + classifier('classify'))
        expect(result.errors).toEqual([])
        expect(result.warnings).toContainEqual(
          expect.objectContaining({
            key: 'steps.guarded.when',
            problem: expect.stringMatching(/risk|classif/i),
          }),
        )
      })

      it.each([
        ['classify', ''],
        ['review', ''],
        ['review', ', with: { classify: true }'],
        ['refine-story', ''],
        ['refine-story', ', with: { classify: true }'],
      ])('does not warn after %s %s', (kind, option) => {
        const result = validateRisk(classifier(kind, option) + condition('has'))
        expect(result.errors).toEqual([])
        expect(result.warnings.filter(warning => warning.key === 'steps.guarded.when')).toEqual([])
      })

      it('does not warn for a non-risk label', () => {
        const result = validateRisk(condition('has', 'cost:red'))
        expect(result.errors).toEqual([])
        expect(result.warnings.filter(warning => warning.key === 'steps.guarded.when')).toEqual([])
      })
    })

    describe('escalation diagnostics (#728 AC-15)', () => {
      const implement = (rules: string) => `  implement:
    kind: implement
    ${rules}
`
      const delivery = (status: string) => FULL.replace(`${status}: stop`, `${status}: continue`)

      it('warns about the declared outcome left to its default', () => {
        const result = check(implement('on-failed: stop\n    escalate: { needs-decision: stop }'))
        expect(result.errors).toEqual([])
        expect(result.warnings.map(({ problem }) => problem)).toEqual([
          expect.stringMatching(/\bblocked\b/i),
        ])
      })

      it.each(['', 'escalate: {}'])(
        'warns for every defaulted return with policy %j (R747-05)',
        rules => {
          const result = check(implement(rules))
          expect(result.errors).toEqual([])
          expect(result.warnings.map(({ problem }) => problem)).toEqual(
            ['failed', 'blocked', 'needs-decision'].map(
              status => `'${status}' is unhandled and uses the default action`,
            ),
          )
        },
      )

      it('only warns about defaulted returns the shorthand does not handle (R747-05)', () => {
        expect(warned(implement('on-failed: stop'))).toEqual([
          "'blocked' is unhandled and uses the default action",
          "'needs-decision' is unhandled and uses the default action",
        ])
      })

      it.each(['exhausted', 'skipped'])(
        'warns when a condition reads impossible status %s',
        status => {
          const result = check(`  implement: { kind: implement, on-failed: continue }
  retry: { kind: implement, when: { output: implement.status, is: [${status}] } }
`)
          expect(result.errors).toEqual([])
          expect(result.warnings).toContainEqual(
            expect.objectContaining({
              file: 'quick.yaml',
              line: 5,
              problem: expect.stringContaining(status),
            }),
          )
        },
      )

      it('accepts a condition reading the outcome of a continued failure', () => {
        expect(
          check(`  implement: { kind: implement, on-failed: continue, escalate: { blocked: stop, needs-decision: stop } }
  retry: { kind: implement, escalate: { ${allStops} }, when: { output: implement.status, is: [failed] } }
`),
        ).toMatchObject({ errors: [], warnings: [] })
      })

      it('warns about an unreachable exhaustion rule on a non-loop step', () => {
        const result = check(implement(`escalate: { ${allStops}, exhausted: continue }`))
        expect(result.errors).toEqual([])
        expect(result.warnings).toContainEqual(
          expect.objectContaining({ key: 'steps.implement.escalate.exhausted' }),
        )
      })

      it('warns when a rule asks for a comment without a comment host', () => {
        const result = check(
          implement(
            'escalate: { failed: stop, blocked: stop, needs-decision: { do: stop, comment: Explain } }',
          ),
        )
        expect(result.errors).toEqual([])
        expect(result.warnings).toContainEqual(
          expect.objectContaining({
            problem: expect.stringMatching(/comment.*host|host.*comment/i),
          }),
        )
      })

      it.each([
        ['blocked', ''],
        ['needs-decision', '  late: { kind: approval }\n'],
      ])(
        'warns about bypassing %s before a merge without prior approval',
        (status, lateApproval) => {
          const result = check(delivery(status).replace(approval, '') + lateApproval)
          expect(result.errors).toEqual([])
          expect(result.warnings).toContainEqual(
            expect.objectContaining({ problem: expect.stringContaining(status) }),
          )
        },
      )

      it('accepts a continued block when approval precedes merge', () => {
        expect(check(delivery('blocked'))).toMatchObject({ errors: [], warnings: [] })
      })
    })
  })
})
