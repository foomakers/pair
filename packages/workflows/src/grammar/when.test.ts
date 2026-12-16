import { describe, expect, it } from 'vitest'
import { whenFailure } from '../engine/next'
import type { RunStateFile } from '../engine/types'
import { validate, type ValidationDeps } from '../validate'
import { judge, type Verdict, type When } from './when'

const deps: ValidationDeps = {
  skillExists: name => name === 'my-skill',
  gateKeys: [],
  launchInputs: ['card'],
  isSafeText: () => true,
}
const SCAN =
  '  scan:\n    kind: generic\n    skill: my-skill\n    outputs: { severity: [low, high], score: integer }\n'
const errorsOf = (when: string) =>
  validate(
    'version: 1\nname: wf\nsteps:\n' +
      SCAN +
      '  act:\n    kind: generic\n    skill: my-skill\n    when: ' +
      when +
      '\n',
    'wf.yaml',
    deps,
  ).errors.map(error => ({ key: error.key, problem: error.problem }))

describe('#838 when grammar (AC-1)', () => {
  it.each([
    [
      'nested',
      '{ all: [{ has: [a] }, { not: { any: [{ output: scan.score, gt: 3 }, { lacks: [b] }] } }] }',
    ],
    ['legacy is list', '{ output: scan.severity, is: [high] }'],
    ['scalar is', '{ output: scan.severity, is: high }'],
    ['exists', '{ not: { output: scan.score, exists: false } }'],
  ])('accepts %s', (_name, when) => expect(errorsOf(when)).toEqual([]))

  it.each([
    ['empty all', '{ all: [] }', 'when.all'],
    ['empty any', '{ any: [] }', 'when.any'],
    ['no operator', '{ output: scan.score }', 'when.output'],
    ['unknown key', '{ nope: 1 }', 'when.nope'],
    ['mixed', '{ all: [{ has: [a] }], has: [b] }', 'when'],
    ['output and card key', '{ output: scan.score, gt: 1, has: [a] }', 'when.output'],
  ])('refuses %s, naming the predicate path', (_name, when, path) => {
    const [error, ...rest] = errorsOf(when)
    expect(rest).toEqual([])
    expect(error?.problem).toContain(path)
  })
})

describe('#838 operator types and references (AC-2, AC-3)', () => {
  it.each([
    [
      'gt on enum',
      '{ all: [{ has: [a] }, { not: { output: scan.severity, gt: 1 } }] }',
      'steps.act.when.all.1.not.gt',
      "when.all[1].not.gt (scan.severity): 'gt' needs a number but scan.severity is string",
    ],
    [
      'is outside the enum',
      '{ output: scan.severity, is: [low, mid] }',
      'steps.act.when.is',
      'when.is (scan.severity): "mid" is not one of low, high',
    ],
    [
      'is wrong type',
      '{ output: scan.score, is: [high] }',
      'steps.act.when.is',
      'when.is (scan.score): "high" is not integer (scan.score)',
    ],
    [
      'unknown step',
      '{ any: [{ output: ghost.x, is: [1] }] }',
      'steps.act.when.any.0.output',
      "when.any[0].output (ghost.x): 'ghost' is not a step before this one",
    ],
    [
      'unknown field',
      '{ output: scan.nothing, is: [1] }',
      'steps.act.when.output',
      "step 'scan' has no output 'nothing'",
    ],
  ])('refuses %s', (_name, when, key, problem) =>
    expect(errorsOf(when)).toEqual([{ key, problem }]),
  )
})

const known = (value: boolean | undefined): Verdict => ({ value, reason: String(value) })
const T = { has: ['t'] },
  F = { has: ['f'] },
  U = { has: ['u'] }
const leaf = async (node: When) =>
  known(node.has?.[0] === 't' ? true : node.has?.[0] === 'f' ? false : undefined)

describe('#838 three-valued logic (AC-4)', () => {
  it.each([
    ['all(true,unknown)', { all: [T, U] }, undefined],
    ['all(false,unknown)', { all: [F, U] }, false],
    ['any(true,unknown)', { any: [T, U] }, true],
    ['any(false,unknown)', { any: [F, U] }, undefined],
    ['not(unknown)', { not: U }, undefined],
    ['not(false)', { not: F }, true],
  ])('%s', async (_name, when, value) => expect((await judge(when, leaf)).value).toBe(value))
})

describe('#838 evaluation (AC-5, AC-6, AC-7)', () => {
  const state = (steps: object) => ({ steps }) as unknown as RunStateFile
  const run = (when: When, steps: object) => whenFailure(when, state(steps), undefined, undefined)
  const scanned = { scan: { state: 'ok', outputs: { score: 7 } } }

  it('runs on true only; false and unknown skip', async () => {
    expect(await run({ output: 'scan.score', gte: 7 }, scanned)).toBeUndefined()
    expect(await run({ output: 'scan.score', gt: 7 }, scanned)).toMatchObject({
      reason: 'scan.score is 7',
    })
    expect(
      await run({ output: 'scan.score', gt: 1 }, { scan: { state: 'skipped' } }),
    ).toMatchObject({ reason: 'scan.score has no value' })
  })
  it('exists is never unknown', async () => {
    expect(
      await run({ output: 'scan.score', exists: false }, { scan: { state: 'skipped' } }),
    ).toBeUndefined()
    expect(
      await run({ output: 'scan.score', exists: true }, { scan: { state: 'skipped' } }),
    ).toBeDefined()
  })
  it('two matching branches run, a skipped check cannot enable a negated branch', async () => {
    const steps = { scan: { state: 'ok', outputs: { score: 7 } }, risk: { state: 'skipped' } }
    const high: When = { output: 'scan.score', gt: 5 }
    const medium: When = { output: 'scan.score', gte: 7 }
    const negated: When = { not: { output: 'risk.level', is: ['low'] } }
    expect(await run(high, steps)).toBeUndefined()
    expect(await run(medium, steps)).toBeUndefined()
    expect(await run(negated, steps)).toBeDefined()
  })
})
