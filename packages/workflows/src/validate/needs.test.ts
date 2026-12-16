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

  })

  describe('#839 inferred dependencies', () => {
    const edgesOf = (steps: string) =>
      validate(wf(steps), 'fan.yaml', deps).edges?.map(
        e => `${e.from}>${e.to}:${e.source}`,
      )
    const READER = `${IMPLEMENT}  review-a: { kind: review, needs: [implement] }
  fix: { kind: fix, needs: [implement], when: { output: review-a.verdict, is: [approved] } }
`

    it('AC-1/AC-7: unions needs with the step read by when, deduplicating as explicit', () => {
      expect(edgesOf(READER)).toEqual([
        'implement>review-a:explicit',
        'implement>fix:explicit',
        'review-a>fix:inferred',
      ])
    })

    it('AC-1: a step with no needs also waits for the previous step (implicit)', () => {
      expect(edgesOf(`${IMPLEMENT}  review-a: { kind: review }\n`)).toEqual([
        'implement>review-a:implicit',
      ])
    })

    it('AC-2: needs [] drops only the implicit wait, keeps the inferred edge', () => {
      expect(
        edgesOf(
          `${IMPLEMENT}  review-a: { kind: review, needs: [implement] }\n  review-b: { kind: review, needs: [], when: { output: review-a.verdict, is: [approved] } }\n`,
        ),
      ).toEqual(['implement>review-a:explicit', 'review-a>review-b:inferred'])
    })

    it.each([
      ['itself', 'a: { kind: review, when: { output: a.verdict, is: [approved] } }', 'a -> a'],
      [
        'two steps',
        'a: { kind: review, needs: [b] }\n  b: { kind: review, needs: [a] }',
        'a -> b -> a',
      ],
      [
        'three steps via an inferred edge',
        'a: { kind: review, needs: [c] }\n  b: { kind: review, needs: [a] }\n  c: { kind: review, needs: [], when: { output: b.verdict, is: [approved] } }',
        'a -> c -> b -> a',
      ],
    ])('AC-3: refuses a cycle of %s naming its steps', (_name, steps, cycle) => {
      expect(problems(`  ${steps}\n`)).toEqual(
        expect.arrayContaining([`dependency cycle: ${cycle}`]),
      )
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
