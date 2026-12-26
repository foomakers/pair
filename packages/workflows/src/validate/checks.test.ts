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

it.each([
  { step: 'implement', valid: true },
  { step: 'review', valid: false },
  { step: 'missing', valid: false },
])('validates that a resume route names an earlier step ($step, #726)', ({ step, valid }) => {
  const { errors } = check(QUICK + `    on-resume: { reason: head-moved, step: ${step} }\n`)
  expect(errors.map(error => error.key)).toEqual(valid ? [] : ['steps.review.on-resume.step'])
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

describe('step prompts (#698 AC-7, AC-9 and approved design §4)', () => {
  const withPromptOptions = (options: string) =>
    QUICK.replace('kind: review', `kind: review\n    ${options}`)

  it.each([
    ['prompt-at', 'prompt-at: before', 'steps.review.prompt-at', /no longer supported/i],
    [
      'unknown placement',
      'prompt: { text: Check tests, at: last }',
      'steps.review.prompt.at',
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
        'prompt:\n      at: before\n      text: |-\n        Check tests\n        Report failures',
      ),
    )
    expect(errors).toEqual([])
    expect(workflow?.steps[1]).toMatchObject({
      prompt: { text: 'Check tests\nReport failures', at: 'before' },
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
      expect(at("{ kind: implement, gates: ['target:pr', quality-gate, 'command:x'] }")).toEqual([])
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

describe('gate command timeout (#923 AC4)', () => {
  const errors = (options: string) =>
    validate(
      `version: 1
name: q
steps:
  gate: { kind: gate, with: { gates: [quality-gate], ${options} } }
`,
      'q.yaml',
      deps,
    ).errors

  it.each([1, 120])('accepts %i minutes', minutes => {
    expect(errors(`command-timeout-minutes: ${minutes}`)).toEqual([])
  })

  it.each([
    [0, /below 1/],
    [1.5, /integer/],
    [121, /above 120/],
  ])('rejects %s minutes', (minutes, problem) => {
    expect(errors(`command-timeout-minutes: ${minutes}`)).toEqual([
      expect.objectContaining({
        key: 'steps.gate.with.command-timeout-minutes',
        problem: expect.stringMatching(problem),
      }),
    ])
  })

  it('rejects an undeclared timeout key', () => {
    expect(errors('command-timeout-seconds: 30')).toEqual([
      expect.objectContaining({
        problem: "unknown key 'command-timeout-seconds'",
      }),
    ])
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
    ])('allows the loop status only after the loop (#728 AC-14, AC-16): %s', (retry, expected) => {
      expect(problems('  implement: { kind: implement }\n' + rounds('') + retry)).toEqual(expected)
    })
    it('wants output and is together', () => {
      expect(
        problems(
          '  implement: { kind: implement }\n  review: { kind: review, when: { output: implement.pr } }\n',
        ),
      ).toEqual(['when.output: output has no operator'])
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
      `  classifier: { kind: ${kind}${kind === 'classify' ? ', script: ./c.sh, outputs: { tier: string }' : ''}${option}, escalate: { ${allStops} } }\n`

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

    it.each(['review', 'refine-story'])('warns after %s: it no longer classifies (#843)', kind => {
      const result = validateRisk(classifier(kind) + condition('has'))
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

    it('warns after classify: it writes no label (#835 AC-7)', () => {
      const result = validateRisk(classifier('classify') + condition('has'))
      expect(result.errors).toEqual([])
      expect(result.warnings).toContainEqual(expect.objectContaining({ key: 'steps.guarded.when' }))
    })

    it.each(['risk', 'Risk'])('does not warn after a labels step replacing %s (#843)', prefix => {
      const result = validateRisk(
        `  publisher: { kind: labels, with: { replace: { ${prefix}: [risk:green] } } }\n` +
          condition('has'),
      )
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
    ])('warns about bypassing %s before a merge without prior approval', (status, lateApproval) => {
      const result = check(delivery(status).replace(approval, '') + lateApproval)
      expect(result.errors).toEqual([])
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ problem: expect.stringContaining(status) }),
      )
    })

    it('accepts a continued block when approval precedes merge', () => {
      expect(check(delivery('blocked'))).toMatchObject({ errors: [], warnings: [] })
    })
  })
})
