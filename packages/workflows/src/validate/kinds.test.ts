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
