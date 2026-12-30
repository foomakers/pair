import {
  addressedSteps,
  applyOverride,
  checkAgainstEngines,
  describeSettings,
  firstExisting,
  parseConfiguration,
  parseWorkflow,
  selectConfiguration,
  settingsFor,
  type Configuration,
  type EngineFacts,
} from '..'
import { expand, expandedWorkflowSource } from '../expand'

const FILE = '/p/claude-medium.yaml'
const BASE = `version: 1
name: claude-medium
defaults: { engine: claude, model: claude-sonnet-5-6, effort: medium }
aliases:
  judge: { model: claude-opus-5-6, effort: high }
steps:
  implement: { effort: low }
`
/** The aliases a workflow declares, with its defaults. */
const DECLARED = {
  build: { model: 'claude-haiku-5-5' },
  judge: { model: 'claude-sonnet-5-6', effort: 'medium' },
}
const parsed = (text = BASE): Configuration => {
  const result = parseConfiguration(text, FILE)
  if (result.configuration === undefined) throw new Error(JSON.stringify(result.errors))
  return result.configuration
}
const facts = (over: Partial<EngineFacts> = {}): EngineFacts => ({
  known: () => true,
  installed: () => true,
  models: () => undefined,
  supportsEffort: () => true,
  ...over,
})

describe('supervisor configuration (#737 T-1)', () => {
  const text = `${BASE}supervisor: { engine: codex, model: codex-x, effort: high }\n`

  it('continues to accept configurations without a supervisor', () => {
    expect(parseConfiguration(BASE, FILE).errors).toEqual([])
  })

  it('preserves supervisor engine, model and effort', () => {
    const result = parseConfiguration(text, FILE)
    expect(result.errors).toEqual([])
    expect(result.configuration).toMatchObject({
      supervisor: { engine: 'codex', model: 'codex-x', effort: 'high' },
    })
  })

  it('validates the supervisor model against its engine', () => {
    const result = checkAgainstEngines(parsed(text), {
      file: FILE,
      facts: facts({ models: engine => (engine === 'codex' ? ['codex-other'] : undefined) }),
    })
    expect(result.errors.map(error => error.key)).toContain('supervisor.model')
  })

  it('rejects unknown supervisor settings', () => {
    const result = parseConfiguration(`${BASE}supervisor: { engine: codex, speed: fast }\n`, FILE)
    expect(result.errors.map(error => error.key)).toContain('supervisor.speed')
  })
})

describe('loop max override (#670 AC-8)', () => {
  const text = `${BASE}  rounds: { max: 5 }\n`
  it('accepts max for a loop id', () => {
    const configuration = parsed(text)
    expect(
      checkAgainstEngines(configuration, {
        file: FILE,
        facts: facts(),
        steps: [{ id: 'rounds', kind: 'loop' }],
        aliases: DECLARED,
      }).errors,
    ).toEqual([])
  })

  it('refuses max for an ordinary step and other options for a loop', () => {
    const configuration = parsed(text)
    expect(
      checkAgainstEngines(configuration, {
        file: FILE,
        facts: facts(),
        steps: [{ id: 'rounds', kind: 'review' }],
      }).errors.map(e => e.problem),
    ).toContain('max is only allowed for a loop id')
    const other = parsed(`${BASE}  rounds: { max: 5, model: codex-x }\n`)
    expect(
      checkAgainstEngines(other, {
        file: FILE,
        facts: facts(),
        steps: [{ id: 'rounds', kind: 'loop' }],
      }).errors.map(e => e.problem),
    ).toContain("only max can be overridden for loop 'rounds'")
  })

  it('refuses another loop key in configuration', () => {
    expect(
      parseConfiguration(`${BASE}  rounds: { until: review }\n`, FILE).errors.some(e =>
        e.problem.includes("unknown key 'until'"),
      ),
    ).toBe(true)
  })
})

describe('workflow-only prompt options (#698 AC-7 and AC-9)', () => {
  it.each([
    ['prompt', 'Check tests'],
    ['prompt-at', 'before'],
  ])('rejects %s in a configuration step', (key, value) => {
    const { configuration, errors } = parseConfiguration(
      `${BASE}  review: { ${key}: ${value} }\n`,
      FILE,
    )
    expect(configuration).toBeUndefined()
    expect(errors).toEqual([
      expect.objectContaining({ key: `steps.review.${key}`, problem: `unknown key '${key}'` }),
    ])
  })
})

describe('#674 AC-5 step-only skill configuration', () => {
  it.each([
    ['defaults.skill', BASE.replace('effort: medium }', 'effort: medium, skill: alternate }')],
    ['aliases.judge.skill', BASE.replace('effort: high }', 'effort: high, skill: alternate }')],
  ])('refuses %s', (key, text) => {
    expect(parseConfiguration(text, FILE).errors).toEqual([
      expect.objectContaining({ key, problem: "unknown key 'skill'" }),
    ])
  })
})

describe('settings of a step (AC-1)', () => {
  const c = parsed()
  it.each([
    ['step over everything', { id: 'implement', alias: 'build' }, 'claude-haiku-5-5', 'low'],
    [
      'configuration alias over workflow default',
      { id: 'review', alias: 'judge' },
      'claude-opus-5-6',
      'high',
    ],
    ['workflow default over defaults', { id: 'fix', alias: 'build' }, 'claude-haiku-5-5', 'medium'],
    ['defaults with no alias', { id: 'x' }, 'claude-sonnet-5-6', 'medium'],
  ])('%s', (_, step, model, effort) => {
    expect(settingsFor(c, step, DECLARED)).toMatchObject({ model, effort })
  })

  it('names the layer of each field', () => {
    expect(describeSettings('fix', settingsFor(c, { id: 'fix', alias: 'build' }, DECLARED))).toBe(
      'fix: engine=claude (defaults) model=claude-haiku-5-5 (workflow) effort=medium (defaults)',
    )
    expect(
      describeSettings('implement', settingsFor(c, { id: 'implement', alias: 'judge' }, DECLARED)),
    ).toBe('implement: engine=claude (defaults) model=claude-opus-5-6 (alias) effort=low (step)')
  })

  it('resolves each field on its own, with mixed engines', () => {
    const s = settingsFor(parsed(`${BASE}  review: { engine: codex }\n`), {
      id: 'review',
      alias: 'judge',
    })
    expect(s).toMatchObject({ engine: 'codex', model: 'claude-opus-5-6', effort: 'high' })
    expect(describeSettings('review', s)).toBe(
      'review: engine=codex (step) model=claude-opus-5-6 (alias) effort=high (alias)',
    )
  })
})

describe('settings of included aliases (#955 AC-1, AC-2, AC-3, AC-5)', () => {
  const root = {
    file: 'root.yaml',
    text: `version: 1
name: root
aliases:
  judge: { model: root-model, effort: low }
  include-63-61-6c-6c-2f-6a-75-64-67-65: { model: reserved-model }
steps:
  direct: { kind: fix, alias: judge }
  call: { uses: leaf }
  repeat-call: { uses: leaf }
  outer: { uses: outer }
`,
  }
  const sources: Record<string, string> = {
    outer: 'steps:\n  middle: { uses: middle }\n',
    middle: 'steps:\n  inner: { uses: leaf }\n',
    leaf: `aliases:
  judge: { model: leaf-model, effort: medium }
steps:
  review: { kind: fix, alias: judge }
  plain: { kind: fix }
  rounds:
    kind: loop
    max: 2
    until: assess
    on-max: fail
    steps:
      assess: { kind: fix, alias: judge }
`,
  }
  const { workflow: expanded } = expand(root, name => ({
    file: `${name}.yaml`,
    text: `version: 1\nname: ${name}\n${sources[name]}`,
  }))
  const frozen = expandedWorkflowSource(expanded!, root)
  const { workflow } = parseWorkflow(frozen.text, frozen.file, true)
  const steps = addressedSteps(workflow!)
  const config: Configuration = {
    version: 1,
    name: 'mine',
    defaults: { engine: 'claude', model: 'base-model', effort: 'high' },
    aliases: { judge: { model: 'configured-model' } },
  }

  it.each([
    ['direct', 'configured-model', 'low', ['alias', 'workflow']],
    ['call/review', 'configured-model', 'medium', ['alias', 'workflow']],
    ['repeat-call/review', 'configured-model', 'medium', ['alias', 'workflow']],
    ['outer/middle/inner/review', 'configured-model', 'medium', ['alias', 'workflow']],
    ['call/rounds/assess', 'configured-model', 'medium', ['alias', 'workflow']],
    ['call/plain', 'base-model', 'high', ['defaults', 'defaults']],
  ])(
    'resolves %s with its declaring workflow defaults after freezing',
    (id, model, effort, [modelSource, effortSource]) => {
      const step = steps.find(candidate => candidate.id === id)!
      expect(settingsFor(config, step, workflow!.aliases)).toMatchObject({
        model,
        effort,
        sources: { model: modelSource, effort: effortSource },
      })
    },
  )

  it('uses the expanded alias before the declared name and a step override before both', () => {
    const step = steps.find(candidate => candidate.id === 'call/review')!
    const overrides: Configuration = {
      ...config,
      aliases: {
        judge: { model: 'configured-model', effort: 'low' },
        [step.alias!]: { model: 'scoped-model' },
      },
      steps: { 'call/review': { effort: 'high' } },
    }
    expect(settingsFor(overrides, step, workflow!.aliases)).toMatchObject({
      model: 'scoped-model',
      effort: 'high',
      sources: { model: 'alias', effort: 'step' },
    })
    expect(settingsFor({ ...overrides, steps: {} }, step, workflow!.aliases)).toMatchObject({
      model: 'scoped-model',
      effort: 'low',
      sources: { model: 'alias', effort: 'alias' },
    })
  })
})

describe('selection (AC-2, AC-3, AC-5)', () => {
  const workflows = {
    default: { configuration: { claude: 'claude-medium', codex: 'codex-medium' } },
    quick: { configuration: 'claude-cheap' },
  }
  const input = { engine: 'claude', workflow: 'delivery', workflows }
  it.each([
    [
      { ...input, flag: 'mine' },
      { name: 'mine', via: '--config' },
    ],
    [
      { ...input, workflow: 'quick' },
      { name: 'claude-cheap', via: 'pair.config.json workflows.quick' },
    ],
    [input, { name: 'claude-medium', via: 'pair.config.json workflows.default' }],
    [
      { ...input, engine: 'codex' },
      { name: 'codex-medium', via: 'pair.config.json workflows.default' },
    ],
    [
      { ...input, engineFlag: 'codex' },
      { name: 'codex-medium', via: 'pair.config.json workflows.default' },
    ],
    [{ engine: 'claude', workflow: 'delivery' }, undefined],
  ])('%j', (given, expected) => {
    expect(selectConfiguration(given)).toEqual(expected)
  })

  it('refuses a map without the engine', () => {
    expect(() => selectConfiguration({ ...input, engine: 'pi' })).toThrow('configuration-not-found')
  })

  it('a project file replaces the knowledge-base file of the same name', () => {
    const present = new Set(['/kb/c.yaml', '/p/c.yaml'])
    expect(firstExisting(['/p/c.yaml', '/kb/c.yaml'], x => present.has(x))).toBe('/p/c.yaml')
    expect(firstExisting(['/p/c.yaml', '/kb/c.yaml'], x => x === '/kb/c.yaml')).toBe('/kb/c.yaml')
  })

  it('refuses a configuration whose defaults.engine differs from --engine', () => {
    const { errors } = checkAgainstEngines(parsed(), {
      file: FILE,
      facts: facts(),
      engineFlag: 'codex',
    })
    expect(errors.map(e => e.key)).toEqual(['defaults.engine'])
  })
})

describe('validation (AC-4)', () => {
  it.each([
    ['unknown top-level key', `${BASE}extra: 1\n`],
    [
      'unknown field',
      BASE.replace(
        'effort: medium',
        'effort: medium, speed: 1'.replace(', speed: 1', ', speed: 1'),
      ),
    ],
    ['wrong type', BASE.replace('effort: medium', 'effort: 3')],
    ['a kinds section', BASE.replace('aliases:', 'kinds:')],
    ['name differs from file', BASE.replace('name: claude-medium', 'name: other')],
    ['an anchor', BASE.replace('defaults:', 'defaults: &a')],
    ['no defaults', 'version: 1\nname: claude-medium\n'],
  ])('error: %s', (_, text) => {
    expect(parseConfiguration(text, FILE).errors.length).toBeGreaterThan(0)
  })

  it('model not in the declared list is an error', () => {
    const { errors } = checkAgainstEngines(parsed(), {
      file: FILE,
      facts: facts({ models: () => ['claude-sonnet-5-6'] }),
    })
    expect(errors.map(e => e.key)).toEqual(['aliases.judge.model'])
  })

  it('accepts a model confirmed by a non-exhaustive engine cache', () => {
    const result = checkAgainstEngines(parsed(), {
      file: FILE,
      facts: facts({ recognizesModel: (_engine, model) => model === 'claude-opus-5-6' }),
    })
    expect(result.warnings.map(w => w.key)).not.toContain('aliases.judge.model')
  })

  it('no list: a malformed id is an error, a well-formed one a warning', () => {
    expect(
      checkAgainstEngines(parsed(BASE.replace('claude-opus-5-6', 'big model')), {
        file: FILE,
        facts: facts(),
      }).errors,
    ).toHaveLength(1)
    expect(
      checkAgainstEngines(parsed(), { file: FILE, facts: facts() }).warnings.length,
    ).toBeGreaterThan(0)
  })

  it('an effort that is not a plain level word is an error', () => {
    const { errors } = checkAgainstEngines(
      parsed(BASE.replace('effort: high', "effort: 'high\"; rm'")),
      {
        file: FILE,
        facts: facts(),
      },
    )
    expect(errors.map(e => e.key)).toEqual(['aliases.judge.effort'])
  })

  it('an alias the workflow does not declare is an error', () => {
    const steps = [{ id: 'implement', alias: 'build' }]
    expect(
      checkAgainstEngines(parsed(), { file: FILE, steps, aliases: DECLARED, facts: facts() })
        .errors,
    ).toEqual([])
    const { errors } = checkAgainstEngines(parsed(), {
      file: FILE,
      steps,
      aliases: { build: {} },
      facts: facts(),
    })
    expect(errors.map(e => [e.key, e.problem])).toEqual([
      ['aliases.judge', "alias 'judge' is not one the workflow declares"],
    ])
  })

  it.each([
    {
      name: 'accepts an include-only alias with a model valid on its engine',
      engines: ['codex'],
      model: 'codex-x',
      modelProblems: [],
      scoped: false,
    },
    {
      name: 'checks the model against every engine using the included alias',
      engines: ['claude', 'codex'],
      model: 'other-model',
      modelProblems: [
        "model 'other-model' is not one claude declares",
        "model 'other-model' is not one codex declares",
      ],
      scoped: false,
    },
    {
      name: 'checks a scoped model against the engine inherited from its plain alias',
      engines: ['claude'],
      model: 'codex-x',
      modelProblems: [],
      scoped: true,
    },
  ])('#955 AC-4: $name', ({ engines, model, modelProblems, scoped }) => {
    const includes = engines.map(engine => `  ${engine}: { uses: ${engine} }`).join('\n')
    const { workflow, errors } = expand(
      { file: 'root.yaml', text: `version: 1\nname: root\nsteps:\n${includes}\n` },
      engine => ({
        file: `${engine}.yaml`,
        text: `version: 1
name: ${engine}
aliases:
  judge: { engine: ${engine} }
steps:
  review: { kind: fix, alias: judge }
`,
      }),
    )
    if (workflow === undefined) throw new Error(JSON.stringify(errors))
    const steps = addressedSteps(workflow)
    const aliases = scoped
      ? { judge: { engine: 'codex', effort: 'high' }, [steps[0]!.alias!]: { model } }
      : { judge: { model, effort: 'high' } }
    const result = checkAgainstEngines(
      { ...parsed(), aliases, steps: {} },
      {
        file: FILE,
        steps,
        aliases: workflow.aliases,
        facts: facts({
          models: engine => (engine === 'codex' ? ['codex-x'] : ['claude-sonnet-5-6']),
          supportsEffort: engine => engine !== 'codex',
        }),
      },
    )
    expect({
      errors: result.errors.map(e => [e.key, e.problem]).sort(),
      warnings: result.warnings.map(w => [w.key, w.problem]),
    }).toEqual({
      errors: modelProblems.map(problem => ['aliases.judge.model', problem]),
      warnings: [['aliases.judge.effort', 'codex has no effort flag: the value is ignored']],
    })
  })

  it.each([
    ['b/review: { engine: codex, model: codex-x }', []],
    ['b/review: { engine: codex }', ["model 'claude-sonnet-5-6' is not one codex declares"]],
  ])('#955 R956-F1: validates the model used with %s', (override, modelProblems) => {
    const { workflow, errors } = expand(
      {
        file: 'root.yaml',
        text: 'version: 1\nname: root\nsteps:\n  a: { uses: child }\n  b: { uses: child }\n',
      },
      () => ({
        file: 'child.yaml',
        text: `version: 1
name: child
aliases:
  judge: {}
steps:
  review: { kind: fix, alias: judge }
`,
      }),
    )
    if (workflow === undefined) throw new Error(JSON.stringify(errors))
    const configuration = parsed(`version: 1
name: claude-medium
defaults: { engine: claude }
aliases:
  judge: { engine: claude, model: claude-sonnet-5-6 }
steps:
  ${override}
`)
    const result = checkAgainstEngines(configuration, {
      file: FILE,
      steps: addressedSteps(workflow),
      aliases: workflow.aliases,
      facts: facts({
        models: engine => (engine === 'codex' ? ['codex-x'] : ['claude-sonnet-5-6']),
      }),
    })
    expect(result.errors.map(e => [e.key, e.problem])).toEqual(
      modelProblems.map(problem => ['aliases.judge.model', problem]),
    )
  })

  it.each([
    ['direct', ''],
    ['expanded', '  call: { uses: child }\n'],
    ['frozen', '  call: { uses: child }\n'],
  ])(
    '#955 R956-F2: rejects an undeclared alias with a literal scoped-looking key (%s)',
    (mode, include) => {
      const literal = 'include-63-61-6c-6c-2f-6a-75-64-67-65'
      const source = {
        file: 'root.yaml',
        text: `version: 1
name: root
aliases:
  ${literal}: {}
steps:
  review: { kind: fix, alias: ${literal} }
${include}`,
      }
      const expanded = expand(source, () => ({
        file: 'child.yaml',
        text: 'version: 1\nname: child\nsteps:\n  review: { kind: fix }\n',
      }))
      if (expanded.workflow === undefined) throw new Error(JSON.stringify(expanded.errors))
      const { workflow, errors } =
        mode === 'frozen'
          ? parseWorkflow(expandedWorkflowSource(expanded.workflow, source).text, source.file, true)
          : expanded
      if (workflow === undefined) throw new Error(JSON.stringify(errors))
      const result = checkAgainstEngines(parsed(), { file: FILE, facts: facts(), workflow })
      expect(result.errors.map(error => [error.key, error.problem])).toEqual([
        ['aliases.judge', "alias 'judge' is not one the workflow declares"],
      ])
    },
  )

  it.each([
    ['include', '', 'aliases:\n  judge: {}\n', []],
    [
      'root',
      'aliases:\n  include-63-61-6c-6c-2f-6a-75-64-67-65: {}\n',
      '',
      ["alias 'judge' is not one the workflow declares"],
    ],
  ])(
    '#955 AC-4 R956-F2: validates an unused alias declared by the %s after freezing',
    (_origin, rootAliases, childAliases, expected) => {
      const source = {
        file: 'root.yaml',
        text: `version: 1\nname: root\n${rootAliases}steps:\n  call: { uses: child }\n`,
      }
      const expanded = expand(source, () => ({
        file: 'child.yaml',
        text: `version: 1\nname: child\n${childAliases}steps:\n  review: { kind: fix }\n`,
      }))
      if (expanded.workflow === undefined) throw new Error(JSON.stringify(expanded.errors))
      const frozen = expandedWorkflowSource(expanded.workflow, source)
      const { workflow, errors } = parseWorkflow(frozen.text, frozen.file, true)
      if (workflow === undefined) throw new Error(JSON.stringify(errors))
      const result = checkAgainstEngines(parsed(), { file: FILE, facts: facts(), workflow })
      expect(result.errors.map(error => error.problem)).toEqual(expected)
    },
  )

  it('an engine used but not installed refuses; an unknown step id and an unsupported effort warn', () => {
    const steps = [{ id: 'implement' }]
    const result = checkAgainstEngines(parsed(`${BASE}  ghost: { effort: low }\n`), {
      file: FILE,
      steps,
      aliases: DECLARED,
      facts: facts({ installed: () => false, supportsEffort: () => false }),
    })
    expect(result.errors.map(e => e.problem)).toEqual(["engine 'claude' is not installed"])
    expect(result.warnings.map(w => w.key)).toEqual(
      expect.arrayContaining(['steps.ghost', 'defaults.effort']),
    )
  })

  it('an engine only an unused alias names is not required installed', () => {
    const steps = [{ id: 'implement', alias: 'build' }]
    const text = BASE.replace('judge: {', 'judge: { engine: codex,')
    const result = checkAgainstEngines(parsed(text), {
      file: FILE,
      steps,
      aliases: DECLARED,
      facts: facts({ installed: e => e === 'claude' }),
    })
    expect(result.errors).toEqual([])
  })
})

describe('override (AC-6)', () => {
  const base = { ...parsed() }
  it('deep-merges field by field and validates the result', () => {
    const out = applyOverride(base, '{"aliases":{"judge":{"model":"m2"}}}', FILE)
    if ('problem' in out) throw new Error(out.problem)
    expect(out.parsed.configuration?.aliases?.['judge']).toEqual({ model: 'm2', effort: 'high' })
    expect(out.parsed.configuration?.defaults.model).toBe('claude-sonnet-5-6')
  })

  it('an invalid merge is refused with errors', () => {
    const out = applyOverride(base, '{"aliases":{"judge":{"speed":1}}}', FILE)
    expect('parsed' in out && out.parsed.errors.length).toBeGreaterThan(0)
  })

  it.each(['{', '[1]'])('not a JSON object: %s', text => {
    expect(applyOverride(base, text, FILE)).toHaveProperty('problem')
  })

  it('with no base, needs a complete defaults', () => {
    const bare = applyOverride(undefined, '{"aliases":{"judge":{"model":"m"}}}', 'override.yaml')
    expect('parsed' in bare && bare.parsed.errors.length).toBeGreaterThan(0)
    const whole = applyOverride(undefined, '{"defaults":{"engine":"claude"}}', 'override.yaml')
    expect('parsed' in whole && whole.parsed.errors).toEqual([])
  })
})

describe('key telemetry (AC-9)', () => {
  it.each([true, false])('reads %s', value => {
    expect(parsed(`${BASE}telemetry: ${String(value)}\n`).telemetry).toBe(value)
  })
  it('refuses a non-boolean', () => {
    expect(
      parseConfiguration(`${BASE}telemetry: yes please\n`, FILE).errors.length,
    ).toBeGreaterThan(0)
  })
})

describe('the shipped configurations with quick and full', () => {
  const files = import.meta.glob('../../../knowledge-hub/dataset/.pair/adoption/tech/*/*.yaml', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>
  const text = (path: string) => {
    const [file, source] = Object.entries(files).find(([key]) => key.endsWith(path)) ?? []
    if (file === undefined || source === undefined) throw new Error(`not shipped: ${path}`)
    return [source, file] as const
  }
  const { workflow } = parseWorkflow(...text('/workflows/quick.yaml'))
  const shipped = (name: string): Configuration => {
    const result = parseConfiguration(...text(`/configurations/${name}.yaml`))
    if (result.configuration === undefined) throw new Error(JSON.stringify(result.errors))
    return result.configuration
  }

  it('quick assigns the agent aliases and leaves the host gate without an alias', () => {
    expect(Object.keys(workflow?.aliases ?? {})).toEqual(['build', 'judge'])
    expect(workflow?.steps.map(step => [step.id, step.alias])).toEqual([
      ['implement', 'build'],
      ['classify', undefined],
      ['review', 'judge'],
      ['fix', 'build'],
      ['gate', undefined],
    ])
  })

  it('ships profile, base and full configurations', () => {
    const names = Object.keys(files)
      .filter(path => path.includes('/configurations/'))
      .map(path => path.replace(/^.*\//, '').replace('.yaml', ''))
    expect(names.sort()).toEqual(
      [
        'claude',
        'claude-cheap',
        'claude-full',
        'claude-high',
        'claude-medium',
        'codex',
        'codex-cheap',
        'codex-full',
        'codex-high',
        'codex-medium',
      ].sort(),
    )
  })

  // Per quick step (implement, review, fix): [model, effort].
  const expectedSettings: Record<string, [string, string][]> = {
    'claude-medium': [
      ['claude-sonnet-5-6', 'medium'],
      ['claude-opus-5-6', 'high'],
      ['claude-sonnet-5-6', 'medium'],
    ],
    'claude-high': Array.from({ length: 3 }, () => ['claude-opus-5-6', 'high']),
    'codex-medium': [
      ['gpt-6.1-terra', 'medium'],
      ['gpt-6.2-sol', 'high'],
      ['gpt-6.1-terra', 'medium'],
    ],
    'codex-high': Array.from({ length: 3 }, () => ['gpt-6.2-sol', 'high']),
    claude: [
      ['claude-sonnet-5-6', 'medium'],
      ['claude-sonnet-5-6', 'medium'],
      ['claude-sonnet-5-6', 'medium'],
    ],
    'claude-cheap': [
      ['claude-haiku-5-5', 'medium'],
      ['claude-sonnet-5-6', 'medium'],
      ['claude-haiku-5-5', 'medium'],
    ],
    'codex-cheap': [
      ['gpt-6-luna', 'medium'],
      ['gpt-6.1-terra', 'medium'],
      ['gpt-6-luna', 'medium'],
    ],
  }
  it.each([
    ['claude-cheap', 'claude', 'claude-cheap'],
    ['claude-medium', 'claude', 'claude-medium'],
    ['claude-high', 'claude', 'claude-high'],
    ['claude', 'claude', 'claude-medium'],
    ['codex-cheap', 'codex', 'codex-cheap'],
    ['codex-medium', 'codex', 'codex-medium'],
    ['codex-high', 'codex', 'codex-high'],
    ['codex', 'codex', 'codex-medium'],
  ])('%s runs quick on %s with the %s settings', (name, engine, settings) => {
    const expected = expectedSettings[name] ?? expectedSettings[settings]!
    const c = shipped(name)
    const steps = workflow?.steps ?? []
    expect(
      checkAgainstEngines(c, { file: name, steps, aliases: workflow?.aliases, facts: facts() })
        .errors,
    ).toEqual([])
    expect(
      steps
        .filter(step => step.kind !== 'gate' && step.uses === undefined)
        .map(step => {
          const s = settingsFor(c, step, workflow?.aliases)
          return [s.engine, s.model, s.effort]
        }),
    ).toEqual(expected.map(([model, effort]) => [engine, model, effort]))
  })

  it.each([
    ['claude-medium', 'claude', 'claude-sonnet-5-6', 'claude-opus-5-6'],
    ['claude-full', 'claude', 'claude-sonnet-5-6', 'claude-opus-5-6'],
    ['codex-full', 'codex', 'gpt-6.1-terra', 'gpt-6.2-sol'],
  ])(
    '%s resolves the shipped full include aliases (#955 AC-1, AC-5)',
    (name, engine, build, judge) => {
      const workflowSource = (name: string) => {
        const [source, file] = text(`/workflows/${name}.yaml`)
        return { text: source, file }
      }
      const { workflow, errors } = expand(workflowSource('full'), workflowSource)
      expect(errors).toEqual([])
      if (workflow === undefined) throw new Error('full did not expand')

      const configuration = shipped(name)
      const steps = addressedSteps(workflow)
      expect(
        checkAgainstEngines(configuration, {
          file: name,
          steps,
          aliases: workflow.aliases,
          facts: facts(),
        }).errors,
      ).toEqual([])

      const sources = { engine: 'alias', model: 'alias', effort: 'alias' }
      expect(
        Object.fromEntries(
          steps
            .filter(step => step.alias !== undefined)
            .map(step => [step.id, settingsFor(configuration, step, workflow.aliases)]),
        ),
      ).toEqual({
        'refinement/refine': { engine, model: judge, effort: 'high', sources },
        'refinement/tasks': { engine, model: build, effort: 'medium', sources },
        'delivery/implement': { engine, model: build, effort: 'medium', sources },
        'delivery/rounds/review': { engine, model: judge, effort: 'high', sources },
        'delivery/rounds/fix': { engine, model: build, effort: 'medium', sources },
        'delivery/final-review': { engine, model: judge, effort: 'high', sources },
      })
    },
  )
})

describe('risk-tier configuration selection (#707)', () => {
  const workflows = {
    quick: {
      configuration: 'claude-medium',
      tiers: {
        'risk:red': { claude: 'claude-high', codex: 'codex-high' },
        'risk:green': 'claude-cheap',
      },
    },
    standard: { configuration: 'claude-medium' },
    review: { tiers: { 'risk:yellow': 'claude-high' } },
    default: {
      configuration: 'claude',
      tiers: { 'risk:red': 'claude-high' },
    },
  }
  const input = { engine: 'claude', workflow: 'quick', workflows }

  it.each([
    {
      behavior: 'chooses a matching label over the workflow configuration (AC-1)',
      given: { ...input, labels: ['risk:green'] },
      expected: { name: 'claude-cheap', via: 'pair.config.json workflows.quick.tiers.risk:green' },
    },
    {
      behavior: 'chooses the first match in config order using the selected engine (AC-1)',
      given: { ...input, engineFlag: 'codex', labels: ['risk:green', 'risk:red'] },
      expected: { name: 'codex-high', via: 'pair.config.json workflows.quick.tiers.risk:red' },
    },
    {
      behavior: 'chooses a default tier when the workflow has no mapping (AC-1, AC-6)',
      given: { ...input, workflow: 'delivery', labels: ['risk:red'] },
      expected: { name: 'claude-high', via: 'pair.config.json workflows.default.tiers.risk:red' },
    },
    {
      behavior: 'uses the workflow configuration when no tier matches (AC-2)',
      given: { ...input, labels: ['risk:yellow'] },
      expected: { name: 'claude-medium', via: 'pair.config.json workflows.quick' },
    },
    {
      behavior: 'uses an existing workflow configuration without tiers (AC-2)',
      given: { ...input, workflow: 'standard', labels: ['risk:red'] },
      expected: { name: 'claude-medium', via: 'pair.config.json workflows.standard' },
    },
    {
      behavior: 'uses the default configuration after a named mapping has no match (AC-2)',
      given: { ...input, workflow: 'review', labels: ['risk:red'] },
      expected: { name: 'claude', via: 'pair.config.json workflows.default' },
    },
    {
      behavior: 'uses the default configuration when card labels are unavailable (AC-2)',
      given: { ...input, workflow: 'delivery' },
      expected: { name: 'claude', via: 'pair.config.json workflows.default' },
    },
    {
      behavior: 'gives the explicit configuration priority over a matching tier (AC-3)',
      given: { ...input, flag: 'mine', labels: ['risk:red'] },
      expected: { name: 'mine', via: '--config' },
    },
  ])('$behavior', ({ given, expected }) => {
    expect(selectConfiguration(given)).toEqual(expected)
  })

  it('rejects the selected tier when it has no entry for the engine (AC-4)', () => {
    const given = { ...input, engine: 'pi', labels: ['risk:red', 'risk:green'] }
    expect(() => selectConfiguration(given)).toThrow(
      "configuration-not-found: pair.config.json workflows.quick.tiers.risk:red has no entry for engine 'pi'",
    )
  })
})
