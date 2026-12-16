import { cardStateOf, formatError } from '.'
import { normalizeScript, parseWorkflow } from './parse'

const QUICK = `version: 1
name: quick
description: Implement a card and review the result.
steps:
  implement:
    kind: implement
    with:
      gates: [quality-gate]
  review:
    kind: review
`

/** `QUICK` with one part replaced — every refusal below is one seeded departure from a valid file. */
const seeded = (from: string, to: string) => QUICK.replace(from, to)
const PLAIN = 'write the value in full, as plain YAML'
const STEP_ID = '^[a-z][a-z0-9-]*$'

describe('card state of a step (#672 AC-13)', () => {
  const stepWith = (extra: string) =>
    parseWorkflow(
      QUICK.replace('kind: review\n', `kind: review\n    ${extra}\n`),
      'workflows/quick.yaml',
    )

  it.each([
    ['implement', undefined, { state: 'In Progress', when: 'start' }],
    ['fix', undefined, { state: 'In Progress', when: 'start' }],
    ['review', undefined, { state: 'Review', when: 'start' }],
    ['generic', undefined, undefined],
    ['review', 'none', undefined],
    ['merge', undefined, { state: 'Done', when: 'end' }],
    ['merge', 'none', undefined],
    ['merge', 'Review', { state: 'Review', when: 'start' }],
    ['gate', undefined, undefined],
    ['generic', 'Done', { state: 'Done', when: 'end' }],
    ['generic', 'Ready', { state: 'Ready', when: 'end' }],
    ['implement', 'Review', { state: 'Review', when: 'start' }],
  ] as const)('%s with state %s', (kind, state, expected) => {
    expect(cardStateOf({ kind, ...(state && { state }) })).toEqual(expected)
  })

  it('reads the state key and refuses a value that is not a macrostate or none', () => {
    expect(stepWith('state: Review').workflow?.steps[1]?.state).toBe('Review')
    expect(stepWith('state: Shipped').errors.length).toBeGreaterThan(0)
  })
})

describe('interactive steps (#696 AC-2)', () => {
  it.each([true, false])('reads interactive: %s as a boolean', interactive => {
    const { workflow, errors } = parseWorkflow(
      seeded('kind: review', `kind: review\n    interactive: ${String(interactive)}`),
      'workflows/quick.yaml',
    )
    expect(errors).toEqual([])
    expect(workflow?.steps[1]).toMatchObject({ interactive })
  })

  it('rejects a quoted boolean', () => {
    const { errors } = parseWorkflow(
      seeded('kind: review', 'kind: review\n    interactive: "true"'),
      'workflows/quick.yaml',
    )
    expect(errors).toEqual([
      expect.objectContaining({
        line: 11,
        key: 'steps.review.interactive',
        problem: 'expected boolean, found string "true"',
      }),
    ])
  })
})

describe('step context and prompt (#698 AC-1, AC-2, AC-4, AC-6, AC-7)', () => {
  const file = 'workflows/quick.yaml'
  const parseReview = (extra: string) =>
    parseWorkflow(seeded('kind: review', `kind: review\n    ${extra}`), file)

  it.each(['fresh', 'handoff', 'resume'])('reads context: %s', context => {
    const { workflow, errors } = parseReview(`context: ${context}`)
    expect(errors).toEqual([])
    expect(workflow?.steps[1]).toMatchObject({ context })
  })

  it('refuses a context outside the three modes', () => {
    const { errors } = parseReview('context: reuse')
    expect(errors).toEqual([
      expect.objectContaining({
        file,
        line: 11,
        key: 'steps.review.context',
        problem: expect.stringContaining('unknown value'),
      }),
    ])
  })

  it.each(['before', 'with', 'after'])('reads prompt.at: %s with literal prompt text', position => {
    const text = 'Review {card} and {{ head }}.'
    const { workflow, errors } = parseReview(
      `prompt: { text: ${JSON.stringify(text)}, at: ${position} }`,
    )
    expect(errors).toEqual([])
    expect(workflow?.steps[1]).toMatchObject({ prompt: { text, at: position } })
  })

  it.each([
    ['literal', 'prompt: Check tests', { text: 'Check tests', at: 'after' }],
    [
      'multiline literal',
      'prompt: |-\n      Check\n      tests',
      { text: 'Check\ntests', at: 'after' },
    ],
    ['text object', 'prompt: { text: Check tests }', { text: 'Check tests', at: 'after' }],
    ['file object', 'prompt: { file: p.md, at: with }', { file: 'p.md', at: 'with' }],
  ])('normalizes a %s prompt (#836 AC-1, AC-2)', (_form, source, prompt) => {
    const { workflow, errors } = parseReview(source)
    expect(errors).toEqual([])
    expect(workflow?.steps[1]?.prompt).toEqual(prompt)
  })

  it.each([
    [
      'both text and file',
      'prompt: { text: a, file: p.md }',
      'steps.review.prompt',
      'both text and file',
    ],
    [
      'neither text nor file',
      'prompt: { at: before }',
      'steps.review.prompt',
      'neither text nor file',
    ],
    ['an unknown key', 'prompt: { text: a, role: x }', 'steps.review.prompt.role', 'unknown'],
    ['whitespace-only text', 'prompt: { text: "  " }', 'steps.review.prompt.text', ''],
    ['prompt-at', 'prompt: a\n    prompt-at: before', 'steps.review.prompt-at', 'prompt-at'],
  ])('refuses %s in a prompt (#836 AC-4, AC-7)', (_name, source, key, problem) => {
    const { errors } = parseReview(source)
    expect(errors).toEqual([
      expect.objectContaining({
        file,
        line: 11 + (source.includes('\n') ? 1 : 0),
        key,
        problem: expect.stringContaining(problem),
      }),
    ])
  })

  it('names the replacement of prompt-at', () => {
    expect(parseReview('prompt-at: before').errors[0]?.fix).toBe('use prompt.at')
  })

  const maxPrompt = `${'check '.repeat(299)}tests`

  it('accepts a prompt of 300 words without a placement', () => {
    const { workflow, errors } = parseReview(`prompt: "${maxPrompt}"`)
    expect(errors).toEqual([])
    expect(workflow?.steps[1]).toMatchObject({ prompt: { text: maxPrompt, at: 'after' } })
  })

  it('refuses a prompt of 301 words with a positioned limit error', () => {
    const { workflow, errors } = parseReview(`prompt: |-\n      ${maxPrompt}\n      again`)
    expect(workflow).toBeUndefined()
    expect(errors).toEqual([
      expect.objectContaining({
        file,
        line: 11,
        key: 'steps.review.prompt',
        problem: expect.stringContaining('300'),
      }),
    ])
  })

  it('refuses a prompt that is not text', () => {
    const { errors } = parseReview('prompt: 42')
    expect(errors).toEqual([
      expect.objectContaining({
        key: 'steps.review.prompt',
        problem: expect.stringContaining('expected string'),
      }),
    ])
  })
})

describe('workflow aliases (#672 AC-11)', () => {
  const ALIASED = QUICK.replace(
    'steps:\n',
    'aliases:\n  build: { effort: medium }\n  judge: { engine: claude, model: claude-opus-5-5, effort: high }\nsteps:\n',
  )
    .replace('kind: implement\n', 'kind: implement\n    alias: build\n')
    .replace('kind: review\n', 'kind: review\n    alias: judge\n')

  it('reads the declared aliases and the alias of each step', () => {
    const { workflow, errors } = parseWorkflow(ALIASED, 'workflows/quick.yaml')
    expect(errors).toEqual([])
    expect(workflow?.aliases).toEqual({
      build: { effort: 'medium' },
      judge: { engine: 'claude', model: 'claude-opus-5-5', effort: 'high' },
    })
    expect(workflow?.steps.map(step => step.alias)).toEqual(['build', 'judge'])
  })

  it.each([
    [
      'a step citing an undeclared alias',
      ALIASED.replace('alias: judge', 'alias: ghost'),
      { key: 'steps.review.alias', problem: "alias 'ghost' is not declared in aliases" },
    ],
    [
      'a step citing an alias with no aliases at all',
      QUICK.replace('kind: review\n', 'kind: review\n    alias: judge\n'),
      { key: 'steps.review.alias', problem: "alias 'judge' is not declared in aliases" },
    ],
    [
      'an unknown key in an alias default',
      ALIASED.replace('build: { effort: medium }', 'build: { effort: medium, speed: 1 }'),
      { key: 'aliases.build.speed', problem: "unknown key 'speed'" },
    ],
  ])('refuses %s', (_, text, expected) => {
    const { errors } = parseWorkflow(text, 'workflows/quick.yaml')
    expect(errors).toEqual([expect.objectContaining(expected)])
  })
})

describe('escalate grammar (#728 T-5)', () => {
  it('reads short actions and a long action with a card comment', () => {
    const text = seeded(
      '    kind: implement',
      `    kind: implement
    escalate:
      failed: continue
      blocked: stop
      needs-decision: { do: stop, comment: "Decision needed: {reason}" }`,
    )
    const { workflow, errors } = parseWorkflow(text, 'workflows/quick.yaml')
    expect(errors).toEqual([])
    expect(workflow?.steps[0]).toMatchObject({
      escalate: {
        failed: 'continue',
        blocked: 'stop',
        'needs-decision': { do: 'stop', comment: 'Decision needed: {reason}' },
      },
    })
  })
})
describe('workflow assignment (#723 AC-6)', () => {
  const ASSIGNMENT = `version: 1
name: quick
# workflow
steps:
  build:
    kind: implement
    # step
  retry:
    kind: loop
    until: check
    max: 2
    steps:
      check:
        kind: review
        # child
`
  const positions = {
    workflow: { line: 3, key: 'assign' },
    step: { line: 7, key: 'steps.build.assign' },
    child: { line: 15, key: 'steps.retry.steps.check.assign' },
  } as const
  const file = 'workflows/quick.yaml'

  it.each([
    ['me', 'alice', 'unassign'],
    ['alice', 'none', 'me'],
    ['none', 'unassign', 'bot-pair'],
    ['unassign', 'bot-pair', 'alice'],
    ['bot-pair', 'me', 'none'],
  ])('preserves workflow %s, step %s and loop child %s', (assign, step, child) => {
    const text = ASSIGNMENT.replace('# workflow', `assign: ${assign}`)
      .replace('# step', `assign: ${step}`)
      .replace('# child', `assign: ${child}`)
    const { workflow, errors } = parseWorkflow(text, file)
    expect(errors).toEqual([])
    expect(workflow).toMatchObject({
      assign,
      steps: [
        { id: 'build', assign: step },
        { id: 'retry', steps: [{ id: 'check', assign: child }] },
      ],
    })
  })

  it.each([
    ['null', 'workflow'],
    ['7', 'step'],
    ['""', 'child'],
    ['" alice "', 'workflow'],
    ['"@me"', 'step'],
    ['"alice/review"', 'child'],
    ['"alice;true"', 'step'],
  ] as const)('refuses assign: %s at %s with a positioned fix', (value, position) => {
    const text = ASSIGNMENT.replace(`# ${position}`, `assign: ${value}`)
    const { workflow, errors } = parseWorkflow(text, file)
    expect(workflow).toBeUndefined()
    expect(errors).toEqual([
      expect.objectContaining({
        file,
        ...positions[position],
        problem: expect.stringMatching(/expected string|does not match/),
        fix: expect.stringMatching(/^write a value (?:of type string$|matching \^)/),
      }),
    ])
  })
})

describe('parseWorkflow (AC-2)', () => {
  it('reads a valid file into steps in file order', () => {
    const { workflow, errors } = parseWorkflow(QUICK, 'workflows/quick.yaml')
    expect(errors).toEqual([])
    expect(workflow).toMatchObject({ version: 1, name: 'quick' })
    expect(workflow).not.toHaveProperty('assign')
    expect(workflow?.steps).toEqual([
      { id: 'implement', kind: 'implement', with: { gates: ['quality-gate'] } },
      { id: 'review', kind: 'review' },
    ])
  })

  it.each([
    [
      'an unknown version',
      seeded('version: 1', 'version: 2'),
      { line: 1, key: 'version', problem: 'unknown value 2', fix: 'use 1' },
    ],
    [
      'an unknown top-level key',
      seeded('description:', 'descripton:'),
      {
        line: 3,
        key: 'descripton',
        problem: "unknown key 'descripton'",
        fix: 'use one of version, name, select, description, telemetryDirectory, outputs, aliases, assign, params, supervisor, steps',
      },
    ],
    [
      'an unknown step key',
      seeded('    with:\n      gates: [quality-gate]', '    retry: always'),
      {
        line: 7,
        key: 'steps.implement.retry',
        problem: "unknown key 'retry'",
        fix: expect.stringMatching(/^use one of .*\bkind\b.*\bskill\b/),
      },
    ],
    [
      'a kind that is not a name',
      seeded('kind: review', 'kind: Deploy!'),
      {
        line: 10,
        key: 'steps.review.kind',
        problem: '"Deploy!" does not match ^[a-z][a-z0-9-]*$',
        fix: 'write a value matching ^[a-z][a-z0-9-]*$',
      },
    ],
    [
      'empty steps',
      'version: 1\nname: quick\nsteps: {}\n',
      { line: 3, key: 'steps', problem: 'is empty', fix: 'add at least one entry' },
    ],
    [
      'steps with no value',
      'version: 1\nname: quick\nsteps:\n',
      {
        line: 3,
        key: 'steps',
        problem: 'expected object, found null',
        fix: 'write a value of type object',
      },
    ],
    [
      'a duplicate key',
      seeded('  review:\n', '  implement:\n'),
      {
        line: 9,
        key: '',
        problem: 'Map keys must be unique',
        fix: 'remove or rename the second key',
      },
    ],
    [
      'an anchor',
      seeded('gates: [quality-gate]', 'gates: &g [quality-gate]'),
      { line: 8, key: '', problem: 'unsupported construct: anchor &g is not allowed', fix: PLAIN },
    ],
    [
      'an alias',
      seeded('    kind: review', '    kind: review\n    with: *g'),
      { line: 11, key: '', problem: 'unsupported construct: alias *g is not allowed', fix: PLAIN },
    ],
    [
      'a tag',
      seeded('name: quick', 'name: !!str quick'),
      {
        line: 2,
        key: '',
        problem: 'unsupported construct: tag tag:yaml.org,2002:str is not allowed',
        fix: PLAIN,
      },
    ],
    [
      'a name that differs from the file name',
      seeded('name: quick', 'name: fast'),
      {
        line: 2,
        key: 'name',
        problem: "name 'fast' differs from the file name 'quick'",
        fix: 'write name: quick',
      },
    ],
    [
      'a step id that is not a safe directory name',
      seeded('  review:', '  ../review:'),
      {
        line: 9,
        key: 'steps.../review',
        problem: `key '../review' does not match ${STEP_ID}`,
        fix: `rename it to match ${STEP_ID}`,
      },
    ],
    [
      'a step with no kind',
      seeded('    kind: review\n', '    skill: my-skill\n'),
      {
        line: 9,
        key: 'steps.review',
        problem: "a step declares neither 'kind' nor 'uses'",
        fix: "write 'kind' for a step or 'uses' for an included workflow, not both",
      },
    ],
    [
      'a `skill` that is not a skill name',
      seeded('kind: review', 'kind: review\n    skill: My Skill'),
      {
        line: 11,
        key: 'steps.review.skill',
        problem: '"My Skill" does not match ^[A-Za-z0-9][A-Za-z0-9:._-]*$',
        fix: 'write a value matching ^[A-Za-z0-9][A-Za-z0-9:._-]*$',
      },
    ],
    [
      'a `with` that is not a map',
      seeded('kind: review', 'kind: review\n    with: 3'),
      {
        line: 11,
        key: 'steps.review.with',
        problem: 'expected object, found integer 3',
        fix: 'write a value of type object',
      },
    ],
    [
      'a name that is not text',
      seeded('name: quick', 'name: 7'),
      {
        line: 2,
        key: 'name',
        problem: 'expected string, found integer 7',
        fix: 'write a value of type string',
      },
    ],
    [
      'a description that is not text',
      seeded('description: Implement a card and review the result.', 'description: [a]'),
      {
        line: 3,
        key: 'description',
        problem: 'expected string, found array ["a"]',
        fix: 'write a value of type string',
      },
    ],
    [
      'two documents in one file',
      `${QUICK}---\nversion: 1\n`,
      {
        line: 11,
        key: '',
        problem: 'Source contains multiple documents; please use YAML.parseAllDocuments()',
        fix: 'keep one document per file',
      },
    ],
    [
      'a document that is not a map',
      '- quick\n',
      {
        line: 1,
        key: '',
        problem: 'expected object, found array ["quick"]',
        fix: 'write a value of type object',
      },
    ],
  ])('refuses %s, naming file, line, key and fix', (_name, text, expected) => {
    const { workflow, errors } = parseWorkflow(text, 'workflows/quick.yaml')
    expect(workflow).toBeUndefined()
    expect(errors).toContainEqual({ file: 'workflows/quick.yaml', ...expected })
  })

  it('names the line of a YAML syntax error and tells to correct it', () => {
    const { workflow, errors } = parseWorkflow(
      seeded('gates: [quality-gate]', 'gates: [quality-gate'),
      'quick.yaml',
    )
    expect(workflow).toBeUndefined()
    expect(errors[0]).toMatchObject({ file: 'quick.yaml', key: '', fix: 'correct the YAML syntax' })
    expect(errors[0]?.line).toBeGreaterThanOrEqual(8)
    expect(errors[0]?.problem).not.toMatch(/ at line \d+/)
  })

  it('reports a missing required key on the document', () => {
    const { errors } = parseWorkflow('version: 1\nname: quick\n', 'quick.yaml')
    expect(errors.map(formatError)).toEqual([
      "quick.yaml:1: missing key 'steps' — fix: add 'steps'",
    ])
  })

  it('formats an error as file:line: key: problem — fix', () => {
    const { errors } = parseWorkflow(seeded('kind: review', 'kind: Deploy!'), 'quick.yaml')
    expect(errors.map(formatError)).toEqual([
      'quick.yaml:10: steps.review.kind: "Deploy!" does not match ^[a-z][a-z0-9-]*$ — fix: write a value matching ^[a-z][a-z0-9-]*$',
    ])
  })
})
describe('supervisor grammar (#737 AC-1)', () => {
  it('accepts an on-demand supervisor and preserves its declaration', () => {
    const declaration = { uses: 'supervisor', mode: 'on-demand', on: ['blocked', 'failed'] }
    const result = parseWorkflow(
      `${QUICK}\nsupervisor: { uses: supervisor, mode: on-demand, on: [blocked, failed] }\n`,
      'workflows/quick.yaml',
    )
    expect(result.errors).toEqual([])
    expect(result.workflow).toMatchObject({ supervisor: declaration })
  })

  it('accepts a watch supervisor (#740 AC-1)', () => {
    const result = parseWorkflow(
      `${QUICK}\nsupervisor: { uses: supervisor, mode: watch, on: [blocked] }\n`,
      'workflows/quick.yaml',
    )
    expect(result.errors).toEqual([])
    expect(result.workflow?.supervisor?.mode).toBe('watch')
  })

  it('refuses a watch supervisor with concurrent steps (#740 F-6)', () => {
    const { errors } = parseWorkflow(
      `${QUICK.replace('kind: review\n', 'kind: review\n    needs: []\n')}supervisor: { uses: supervisor, mode: watch, on: [blocked] }\n`,
      'workflows/quick.yaml',
    )
    expect(errors).toEqual([
      expect.objectContaining({
        key: 'supervisor.mode',
        problem: expect.stringContaining("'implement' and 'review'"),
      }),
    ])
  })

  it.each(['blocked', 'needs-decision', 'failed', 'exhausted', 'stall'])(
    'accepts trigger %s',
    trigger => {
      const { errors } = parseWorkflow(
        `${QUICK}\nsupervisor: { uses: supervisor, mode: on-demand, on: [${trigger}] }\n`,
        'workflows/quick.yaml',
      )
      expect(errors).toEqual([])
    },
  )

  it.each([
    ['unknown trigger', 'mode: on-demand, on: [unknown]', expect.stringMatching(/^supervisor\.on/)],
    ['unknown mode', 'mode: forever, on: [blocked]', 'supervisor.mode'],
  ])('rejects an %s', (_name, fields, key) => {
    const { errors } = parseWorkflow(
      `${QUICK}\nsupervisor: { uses: supervisor, ${fields} }\n`,
      'workflows/quick.yaml',
    )
    expect(errors).toEqual(expect.arrayContaining([expect.objectContaining({ key })]))
  })
})

describe('needs grammar (#705 AC-2, AC-7)', () => {
  it.each([
    ['a list of earlier step ids', '[a, b]', ['a', 'b']],
    ['an empty list', '[]', []],
  ])('accepts %s', (_name, value, expected) => {
    const { workflow, errors } = parseWorkflow(
      QUICK.replace('kind: review\n', `kind: review\n    needs: ${value}\n`),
      'workflows/quick.yaml',
    )
    expect(errors).toEqual([])
    expect(workflow?.steps.find(step => step.id === 'review')).toMatchObject({ needs: expected })
  })

  it('refuses a non-string entry', () => {
    const { errors } = parseWorkflow(
      QUICK.replace('kind: review\n', 'kind: review\n    needs: [1]\n'),
      'workflows/quick.yaml',
    )
    expect(errors).toEqual([
      expect.objectContaining({ key: expect.stringMatching(/^steps\.review\.needs/) }),
    ])
  })
})

describe('script declarations (#836 AC-5, AC-6)', () => {
  const source = { file: 'w.yaml', lines: {} }

  it.each([
    ['path string', 'scripts/check.sh', { file: 'scripts/check.sh', args: [] }],
    ['object', { file: 'scripts/check.sh' }, { file: 'scripts/check.sh', args: [] }],
    [
      'object with options',
      { file: 'c.sh', args: ['-v'], timeout: 5 },
      { file: 'c.sh', args: ['-v'], timeout: 5 },
    ],
  ])('normalizes a %s', (_form, raw, script) => {
    expect(normalizeScript(raw, source, ['script'])).toEqual({ script, errors: [] })
  })

  it.each([
    ['a multiline script', 'echo a\necho b', 'inline scripts are not supported'],
    ['a command string', 'pnpm test --silent', 'inline scripts are not supported'],
    ['an inline object file', { file: 'pnpm test' }, 'inline scripts are not supported'],
    ['a zero timeout', { file: 'c.sh', timeout: 0 }, ''],
    ['an unknown key', { file: 'c.sh', shell: 'sh' }, 'unknown'],
  ])('refuses %s', (_name, raw, problem) => {
    const { script, errors } = normalizeScript(raw, source, ['script'])
    expect(script).toBeUndefined()
    expect(errors).toHaveLength(1)
    expect(errors[0]?.problem).toContain(problem)
  })

  it('tells where to move an inline script', () => {
    expect(normalizeScript('a b', source, ['script']).errors[0]?.fix).toBe('move it to a file')
  })
})
