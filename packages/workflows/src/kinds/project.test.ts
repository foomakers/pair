import { buildMessage, checkAgentResult } from '../dispatch'
import { validate, type ValidationDeps } from '../validate'
import { loadProjectKind, projectKindFinder } from '.'

const KIND = `version: 1
name: security-scan
skill: my-scan
description: Scan the diff.
inputs:
  required: [card]
  properties: { card: { type: string } }
outputs:
  required: [severity]
  properties: { severity: { enum: [low, high] } }
with:
  properties: { depth: { type: string } }
escalations:
  blocked: no scanner installed
`

const load = (text: string, file = 'kinds/security-scan.yaml') => {
  const result = loadProjectKind(text, file)
  if (!('kind' in result)) throw new Error(JSON.stringify(result.errors))
  return result.kind
}

describe('project kind file (#717 AC-6)', () => {
  it.each([
    ['an unknown key', KIND + 'extra: 1\n', 3 + 12, 'extra', "unknown key 'extra'"],
    [
      'a name that differs from the file',
      KIND.replace('name: security-scan', 'name: other'),
      2,
      'name',
      "name 'other' differs from the file name 'security-scan'",
    ],
    ['no skill', KIND.replace('skill: my-scan\n', ''), 1, '', "missing key 'skill'"],
    [
      'a keyword outside the subset',
      KIND.replace('{ type: string } }\noutputs', '{ type: string, format: uri } }\noutputs'),
      7,
      'inputs.properties.card.format',
      "schema keyword 'format' is outside the supported subset",
    ],
  ])('refuses %s, naming file, line, key and fix', (...[, text, line, key, problem]) => {
    const result = loadProjectKind(text, 'kinds/security-scan.yaml')
    expect(result.errors).toContainEqual(
      expect.objectContaining({ file: 'kinds/security-scan.yaml', line, key, problem }),
    )
    expect(result.errors.every(error => error.fix.length > 0)).toBe(true)
  })

  it.each(['review', 'loop', 'gate'])('refuses the reserved name %s', name => {
    const result = loadProjectKind(KIND.replace('security-scan', name), `kinds/${name}.yaml`)
    expect(result.errors.map(error => error.problem)).toContain(
      `'${name}' is the name of a shipped kind or of loop, which a project cannot redefine`,
    )
  })

  it('refuses an unparseable file, naming file and line', () => {
    const result = loadProjectKind('version: 1\nname: [', 'kinds/security-scan.yaml')
    expect(result.errors[0]).toMatchObject({ file: 'kinds/security-scan.yaml' })
    expect(result.errors[0]?.line).toBeGreaterThanOrEqual(1)
  })

  it('accepts a kind with no `with` and no `escalations`', () => {
    const kind = load('version: 1\nname: tiny\nskill: my-scan\n', 'kinds/tiny.yaml')
    expect(kind.with.additionalProperties).toBe(false)
    expect(Object.keys(kind.with.properties ?? {})).toEqual([])
  })
})

describe('project kind step (#717 AC-3, AC-4)', () => {
  const kind = load(KIND)

  it('launches from the declaration: inputs, with values and result block', () => {
    const message = buildMessage(
      { uses: 'my-scan', inputs: { card: '7' }, with: { depth: 'full' } } as never,
      kind,
      { isSafeText: () => true },
    )
    expect(message).toContain('- card: 7')
    expect(message).toContain('- depth: full')
    expect(message).toContain('- severity: ')
    expect(message).toContain('"blocked" — no scanner installed')
  })

  it.each([
    ['ok with the output', '{"status":"ok","summary":"s","severity":"low"}', 'ok', undefined],
    ['ok without the output', '{"status":"ok","summary":"s"}', 'failed', 'invalid-result'],
    [
      'ok with a mistyped output',
      '{"status":"ok","summary":"s","severity":"bad"}',
      'failed',
      'invalid-result',
    ],
    ['blocked', '{"status":"blocked","summary":"s","reason":"r"}', 'blocked', 'r'],
  ])('settles %s', (_name, json, status, reason) => {
    const { result } = checkAgentResult('```json\n' + json + '\n```', kind)
    expect(result.status).toBe(status)
    expect(result.reason).toBe(reason)
  })

  it('names the field and the violation of an invalid output', () => {
    const { result } = checkAgentResult(
      '```json\n{"status":"ok","summary":"s","severity":"bad"}\n```',
      kind,
    )
    expect(result.detail).toContain('severity')
  })
})

const deps = (kinds: Record<string, string>): ValidationDeps => ({
  skillExists: name => ['my-scan', 'pair-process-implement'].includes(name),
  gateKeys: [],
  launchInputs: ['card'],
  isSafeText: () => true,
  projectKindNames: Object.keys(kinds),
  projectKind: name =>
    kinds[name] === undefined ? undefined : { text: kinds[name], file: `kinds/${name}.yaml` },
})

const WORKFLOW = (kind: string, extra = '') => `version: 1
name: scan
steps:
  scan:
    kind: ${kind}
${extra}  after:
    kind: generic
    skill: my-scan
    when: { output: scan.severity, is: [high] }
`

describe('project kind coherence (#717 AC-5, AC-7)', () => {
  it('validates a workflow citing a project kind and its declared output in when', () => {
    expect(
      validate(WORKFLOW('security-scan'), 'scan.yaml', deps({ 'security-scan': KIND })).errors,
    ).toEqual([])
  })

  it.each(['review', 'loop'])('refuses a cited %s shadowed by a project kind file', name => {
    const { errors } = validate(
      WORKFLOW(name),
      'scan.yaml',
      deps({ [name]: KIND.replace('security-scan', name) }),
    )
    expect(errors).toContainEqual(
      expect.objectContaining({
        key: 'steps.scan.kind',
        problem: expect.stringContaining(`kinds/${name}.yaml cannot redefine it`),
        fix: `rename or remove kinds/${name}.yaml`,
      }),
    )
  })

  it('refuses a `with` key the kind does not declare', () => {
    const { errors } = validate(
      WORKFLOW('security-scan', '    with: { speed: fast }\n'),
      'scan.yaml',
      deps({ 'security-scan': KIND }),
    )
    expect(errors.map(error => error.problem).join()).toContain("unknown key 'speed'")
  })

  it('refuses an input that is no launch argument nor earlier output', () => {
    const kinds = { 'security-scan': KIND.replace('required: [card]', 'required: [diff]') }
    const { errors } = validate(WORKFLOW('security-scan'), 'scan.yaml', deps(kinds))
    expect(errors.map(error => error.problem).join()).toContain("input 'diff'")
  })

  it('lists the shipped and the project kinds for an unknown kind', () => {
    const { errors } = validate(WORKFLOW('nope'), 'scan.yaml', deps({ 'security-scan': KIND }))
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ key: 'steps.scan.kind', problem: "unknown kind 'nope'" })
    expect(errors[0]?.fix).toContain('implement')
    expect(errors[0]?.fix).toContain('security-scan')
  })

  it('refuses a cited kind file that is invalid, naming its file', () => {
    const { errors } = validate(
      WORKFLOW('security-scan'),
      'scan.yaml',
      deps({ 'security-scan': KIND + 'extra: 1\n' }),
    )
    expect(errors[0]).toMatchObject({ file: 'kinds/security-scan.yaml', key: 'extra' })
  })

  it('loads only the kinds a workflow cites', () => {
    const read = vi.fn(() => undefined)
    projectKindFinder(read).find('a')
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith('a')
  })
})
