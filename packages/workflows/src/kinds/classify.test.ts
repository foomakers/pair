import { buildMessage } from '../dispatch'
import type { StepLaunch } from '../engine'
import { violations } from '../schema'
import { validate } from '../validate'
import { kindByName } from '.'

describe('#835 classify step sources (AC-2)', () => {
  const check = (step: string) =>
    validate(`version: 1\nname: test\nsteps:\n  work: { kind: classify${step} }\n`, 'test.yaml', {
      skillExists: () => true,
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
    }).errors.map(error => error.problem)

  const out = ', outputs: { tier: string }'
  it.each([
    [`, script: ./c.sh${out}`],
    [`, prompt: Classify it${out}`],
    [`, skill: classifier${out}`],
  ])('accepts exactly one source: %s', step => {
    expect(check(step)).toEqual([])
  })

  it.each([
    [out, 'declares no source'],
    [`, script: ./c.sh, prompt: Classify it${out}`, 'declares several sources (script, prompt)'],
    [', script: ./c.sh', 'declares no outputs'],
  ])('refuses %s naming the step', (step, problem) => {
    expect(check(step)).toEqual([expect.stringContaining(`classify step 'work' ${problem}`)])
  })
})

describe('#713 classification option (AC-3, AC-4, AC-7)', () => {
  it.each([
    ['review', true],
    ['review', false],
    ['review', undefined],
    ['refine-story', true],
    ['refine-story', false],
    ['refine-story', undefined],
  ] as const)('%s accepts and forwards classify %s', (kind, value) => {
    const options = value === undefined ? {} : { classify: value }
    expect(violations(kindByName[kind].with, options)).toEqual([])
    const step: StepLaunch = {
      id: kind,
      kind,
      uses: kindByName[kind].defaultSkill!,
      with: options,
      inputs: { card: '713' },
      attempt: 1,
    }
    const message = buildMessage(step, kindByName[kind], { style: 'slash', isSafeText: () => true })
    if (value === undefined) expect(message).not.toContain('classify:')
    else expect(message).toContain(`classify: ${value}`)
  })

  it.each(['review', 'refine-story'] as const)('%s rejects non-boolean classify', kind => {
    expect(violations(kindByName[kind].with, { classify: 'false' })).not.toEqual([])
  })

  it.each(['implement', 'generic', 'classify'] as const)(
    'rejects classify option on %s and names allowed kinds',
    kind => {
      const skill = kind === 'generic' ? ', skill: custom' : ''
      const yaml = `version: 1\nname: test\nsteps:\n  work: { kind: ${kind}${skill}, with: { classify: false } }\n`
      const { errors } = validate(yaml, 'test.yaml', {
        skillExists: () => true,
        gateKeys: [],
        launchInputs: ['card'],
        isSafeText: () => true,
      })
      const issue = errors.find(error => error.key === 'steps.work.with.classify')
      expect(issue).toBeDefined()
      expect(`${issue?.problem} ${issue?.fix}`).toMatch(/review/)
      expect(`${issue?.problem} ${issue?.fix}`).toMatch(/refine-story/)
    },
  )

  it('rejects unknown options on classify', () => {
    expect(violations(kindByName.classify.with, { unknown: true }).map(v => v.problem)).toContain(
      "unknown key 'unknown'",
    )
  })
})
