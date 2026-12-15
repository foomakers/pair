import { describe, expect, it } from 'vitest'
import { expand, expandedWorkflowSource } from '../expand'
import { parseWorkflow } from '../grammar/parse'
import { parseParamArgs, parseParamsFile } from '.'

const text = (params: string, steps = '  a: { kind: generic, skill: x }', extra = '') =>
  `version: 1\nname: w\n${params}${extra}steps:\n${steps}\n`
const parse = (src: string, sources = {}) => parseWorkflow(src, 'w.yaml', false, { sources })
const problems = (src: string, sources = {}) => parse(src, sources).errors.map(e => e.problem)

describe('params declaration (AC-1)', () => {
  it.each([
    ['unknown type', 'params:\n  x: { type: list }\n', /unknown param type/],
    [
      'default of another type',
      'params:\n  x: { type: number, default: abc }\n',
      /default does not match/,
    ],
    ['missing required', 'params:\n  x: { type: string }\n', /missing required param 'x'/],
  ])('refuses %s', (_name, params, problem) => {
    const [first] = parse(text(params)).errors
    expect(first?.problem).toMatch(problem)
    expect(first?.file).toBe('w.yaml')
    expect(first?.fix).not.toBe('')
  })

  it('refuses a duplicate name through the YAML duplicate-key error', () => {
    expect(
      problems(text('params:\n  x: { type: string, default: a }\n  x: { type: string }\n'))[0],
    ).toMatch(/duplicate|unique/i)
  })
})

describe('resolution (AC-3)', () => {
  const src = text(
    'params:\n  n: { type: number, default: 1 }\n',
    '  a: { kind: generic, skill: x, args: { n: "n=${params.n}" } }',
  )
  const arg = (sources = {}) => parse(src, sources).workflow?.steps[0]?.args?.['n']
  it.each([
    ['default', {}, 'n=1'],
    ['file over default', { file: { n: 2 } }, 'n=2'],
    ['cli over file', { file: { n: 2 }, cli: { n: '3' } }, 'n=3'],
  ])('%s', (_name, sources, expected) => expect(arg(sources)).toBe(expected))

  it.each([
    [{ cli: { n: 'abc' } }, "'abc' is not a number"],
    [{ file: { n: 'abc' } }, 'is not a number'],
    [{ cli: { zz: '1' } }, "unknown param 'zz'"],
  ])('rejects %j', (sources, problem) => expect(problems(src, sources)[0]).toContain(problem))

  it('coerces booleans', () => {
    const b = text(
      'params:\n  b: { type: boolean }\n',
      '  a: { kind: generic, skill: x, with: { flag: "${params.b}" } }',
    )
    expect(parse(b, { cli: { b: 'true' } }).workflow?.steps[0]?.with).toEqual({ flag: true })
    expect(problems(b, { cli: { b: 'yes' } })[0]).toContain('not a boolean')
  })
})

describe('markers (AC-4, AC-5, AC-6)', () => {
  const decl = 'params:\n  n: { type: number, default: 7 }\n  s: { type: string, default: hi }\n'
  it('keeps the type of a whole value and stringifies inside text', () => {
    const w = parse(
      text(
        decl,
        '  a: { kind: generic, skill: x, with: { max: "${params.n}", note: "n=${params.n} ${params.s}" } }',
      ),
    ).workflow
    expect(w?.steps[0]?.with).toEqual({ max: 7, note: 'n=7 hi' })
  })
  it('substitutes skill, uses and file paths', () => {
    const w = parse(
      text(
        decl,
        '  a: { kind: generic, skill: "${params.s}", prompt: { file: "p-${params.s}.md" } }',
      ),
    ).workflow
    expect(w?.steps[0]).toMatchObject({ skill: 'hi', prompt: { file: 'p-hi.md' } })
  })
  it.each([
    ['kind', '  a: { kind: "${params.s}", skill: x }'],
    ['step id', '  "a-${params.s}": { kind: generic, skill: x }'],
    ['kind of a step named with', '  with: { kind: "${params.s}", skill: x }'],
    [
      'needs of a step named prompt',
      '  b: { kind: generic, skill: x }\n  prompt: { kind: generic, skill: x, needs: ["${params.s}"] }',
    ],
    [
      'needs',
      '  b: { kind: generic, skill: x }\n  a: { kind: generic, skill: x, needs: ["${params.s}"] }',
    ],
  ])('rejects a marker in %s', (_name, steps) =>
    expect(problems(text(decl, steps))[0]).toContain('static-only'),
  )
  it('allows a marker under a nested key named like a static key', () => {
    const w = parse(
      text(decl, '  a: { kind: generic, skill: x, prompt: { text: "hi", name: "${params.s}" } }'),
    )
    expect(w.errors.filter(e => e.problem.includes('static-only'))).toEqual([])
  })
  it('turns $${ into a literal and does not interpolate it', () => {
    const w = parse(
      text(decl, '  a: { kind: generic, skill: x, prompt: "cost $${params.n}" }'),
    ).workflow
    expect(w?.steps[0]?.prompt?.text).toBe('cost ${params.n}')
  })
  it('rejects an undeclared marker', () => {
    expect(
      problems(text(decl, '  a: { kind: generic, skill: x, prompt: "${params.zz}" }'))[0],
    ).toContain("undeclared param 'zz'")
  })
  it('freezes the substituted plan without params or markers', () => {
    const source = {
      file: 'w.yaml',
      text: text(decl, '  a: { kind: generic, skill: "${params.s}" }'),
    }
    const w = parse(source.text).workflow!
    const frozen = expandedWorkflowSource(w, source).text
    expect(frozen).not.toContain('params')
    expect(parseWorkflow(frozen, 'w.yaml', true).workflow?.steps[0]?.skill).toBe('hi')
  })
})

describe('include bindings (AC-2, AC-7)', () => {
  const callee = {
    file: 'callee.yaml',
    text: 'version: 1\nname: callee\nparams:\n  skill: { type: string }\n  n: { type: number, default: 1 }\nsteps:\n  s: { kind: generic, skill: "${params.skill}", args: { n: "n=${params.n}" } }\n',
  }
  const root = (inc: string) => ({
    file: 'root.yaml',
    text: `version: 1\nname: root\nparams:\n  k: { type: string, default: real }\nsteps:\n  go:\n    kind: generic\n    uses: callee\n${inc}`,
  })
  const run = (inc: string) => expand(root(inc), name => (name === 'callee' ? callee : undefined))

  it('binds a callee param from the caller param', () => {
    const result = run('    with: { skill: "${params.k}", n: 5 }\n')
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps[0]).toMatchObject({
      id: 'go/s',
      skill: 'real',
      args: { n: 'n=5' },
    })
  })
  it.each([
    ['', "missing required param 'skill'"],
    ['    with: { skill: a, other: 1 }\n', "unknown param 'other'"],
    ['    with: { skill: a, n: x }\n', 'is not a number'],
  ])('refuses %j', (inc, problem) => {
    const [first] = run(inc).errors
    expect(first?.problem).toContain(problem)
    expect(first?.file).toBe('root.yaml')
  })
  it('expands an include and its CLI equivalent to the same steps', () => {
    const direct = expand({ file: 'callee.yaml', text: callee.text }, () => undefined, undefined, {
      cli: { skill: 'real', n: '5' },
    })
    expect(direct.workflow?.steps[0]).toMatchObject({ skill: 'real', args: { n: 'n=5' } })
  })
})

describe('CLI inputs', () => {
  it('parses name=value arguments and refuses malformed or repeated ones', () => {
    expect(parseParamArgs(['a=1', 'b=x=y'])).toEqual({ a: '1', b: 'x=y' })
    expect(() => parseParamArgs(['a'])).toThrow('name=value')
    expect(() => parseParamArgs(['a=1', 'a=2'])).toThrow('twice')
  })
  it('reads a JSON or YAML params file and names the file on failure', () => {
    expect(parseParamsFile('{"a": 1}', 'p.json').values).toEqual({ a: 1 })
    expect(parseParamsFile('a: 1\n', 'p.yaml').values).toEqual({ a: 1 })
    expect(parseParamsFile('- 1\n', 'p.yaml').errors[0]?.file).toBe('p.yaml')
    expect(parseParamsFile('a: [', 'p.yaml').errors[0]?.file).toBe('p.yaml')
  })
})
