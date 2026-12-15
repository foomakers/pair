import { describe, expect, it } from 'vitest'
import { validate, type ValidationDeps } from '.'

const files: Record<string, string> = {
  '/p/workflows/quick.yaml': '',
  '/p/prompts/root.md': 'Root words.',
  '/p/workflows/lib/prompts/inner.md': 'Inner words.',
  '/p/prompts/long.md': 'word '.repeat(301),
}
const LIB = `version: 1
name: lib
steps:
  review:
    kind: generic
    skill: my-skill
    prompt: { file: prompts/inner.md, at: before }
`
const deps: ValidationDeps = {
  skillExists: name => name !== 'lib',
  gateKeys: [],
  launchInputs: ['card'],
  isSafeText: () => true,
  projectRoot: '/p',
  readFile: path => files[path],
  resolveWorkflow: name =>
    name === 'lib' ? { file: '/p/workflows/lib/lib.yaml', text: LIB } : undefined,
}
const run = (prompt: string, over: Partial<ValidationDeps> = {}) =>
  validate(
    `version: 1\nname: quick\nsteps:\n  work:\n    kind: implement\n    prompt: ${prompt}\n`,
    '/p/workflows/quick.yaml',
    { ...deps, ...over },
  )

describe('prompt files (#836 AC-3, AC-7)', () => {
  it('reads a file relative to the workflow that declares it', () => {
    const { workflow, errors } = run('{ file: ../prompts/root.md }')
    expect(errors).toEqual([])
    expect(workflow?.steps[0]?.prompt).toMatchObject({ text: 'Root words.', at: 'after' })
  })

  it('reads an included file relative to the included workflow, not the includer', () => {
    const { workflow, errors } = validate(
      'version: 1\nname: quick\nsteps:\n  lib: { kind: generic, uses: lib }\n',
      '/p/workflows/quick.yaml',
      deps,
    )
    expect(errors).toEqual([])
    expect(workflow?.steps[0]?.prompt).toMatchObject({ text: 'Inner words.', at: 'before' })
  })

  it.each([
    ['a missing file', '{ file: ../prompts/none.md }', 'not found'],
    ['a path escaping the project', '{ file: ../../outside.md }', 'outside the project root'],
    ['an absolute path outside the project', '{ file: /etc/passwd }', 'outside the project root'],
    ['a file over the word limit', '{ file: ../prompts/long.md }', '300'],
  ])('refuses %s with file, line and key', (_name, prompt, problem) => {
    const { workflow, errors } = run(prompt)
    expect(workflow).toBeUndefined()
    expect(errors).toEqual([
      expect.objectContaining({
        file: '/p/workflows/quick.yaml',
        line: 6,
        key: 'steps.work.prompt.file',
        problem: expect.stringContaining(problem),
      }),
    ])
  })

  it('names the included file when its own prompt file is missing', () => {
    const { errors } = validate(
      'version: 1\nname: quick\nsteps:\n  lib: { kind: generic, uses: lib }\n',
      '/p/workflows/quick.yaml',
      { ...deps, readFile: () => undefined },
    )
    expect(errors).toEqual([
      expect.objectContaining({ file: '/p/workflows/lib/lib.yaml', line: 7 }),
    ])
  })
})
