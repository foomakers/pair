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

describe('#843 classification moved to classify-risk (AC-7)', () => {
  it.each(['review', 'refine-story', 'implement', 'generic', 'classify'] as const)(
    'rejects with.classify on %s naming step, key and fix',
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
      expect(issue?.problem).toContain("step 'work'")
      expect(issue?.fix).toContain('classify-risk')
    },
  )

  it.each(['review', 'refine-story'] as const)('%s no longer declares classify', kind => {
    expect(Object.keys(kindByName[kind].with.properties ?? {})).not.toContain('classify')
  })

  it('rejects unknown options on classify', () => {
    expect(violations(kindByName.classify.with, { unknown: true }).map(v => v.problem)).toContain(
      "unknown key 'unknown'",
    )
  })
})
