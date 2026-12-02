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

const check = (text: string, over: Partial<ValidationDeps> = {}) =>
  validate(text, 'quick.yaml', { ...deps, ...over })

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
