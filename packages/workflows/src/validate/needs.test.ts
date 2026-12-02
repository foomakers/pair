import { validate, type ValidationDeps } from '.'
import { expect, it, describe } from 'vitest'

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
      ).toEqual(expect.arrayContaining([expect.stringMatching(/review-a.*review-b.*board state/)]))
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
