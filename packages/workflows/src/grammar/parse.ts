import { isAlias, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument, visit } from 'yaml'
import { subsetViolations, violations, type JsonSchema, type Path } from '../schema'
import {
  paramDeclarationErrors,
  resolveParams,
  substituteParams,
  type BindAt,
  type ParamDeclarations,
  type ParamSources,
} from '../params'
import {
  ALIGN_PR,
  RESOLVE_CONFLICTS,
  ancestorsOf,
  escalationAction,
  errorAt,
  expandedStepSchema,
  expandedWorkflowSchema,
  firstWordBeyond,
  MAX_PROMPT_WORDS,
  nameError,
  scriptSchema,
  stepSchema,
  untilStep,
  workflowSchemaV1,
  type Lines,
  type ParsedWorkflow,
  type Prompt,
  type PromptPosition,
  type Script,
  type Step,
  type When,
  type Workflow,
  type WorkflowError,
} from '.'

/** The Pair YAML parser: the edge that turns source text into a plan. Scheduling, next and record never import it. */

function collectLines(node: unknown, path: Path, counter: LineCounter): Record<string, number> {
  const at = (child: unknown): number =>
    isNode(child) && child.range ? counter.linePos(child.range[0]).line : 1
  if (isMap(node))
    return Object.assign(
      {},
      ...node.items.map(pair => {
        const here = [...path, String(isScalar(pair.key) ? pair.key.value : pair.key)]
        return { [JSON.stringify(here)]: at(pair.key), ...collectLines(pair.value, here, counter) }
      }),
    ) as Record<string, number>
  if (isSeq(node))
    return Object.assign(
      {},
      ...node.items.map((item, index) => ({
        [JSON.stringify([...path, index])]: at(item),
        ...collectLines(item, [...path, index], counter),
      })),
    ) as Record<string, number>
  return {}
}

const SYNTAX_FIX: Readonly<Record<string, string>> = {
  DUPLICATE_KEY: 'remove or rename the second key',
  MULTIPLE_DOCS: 'keep one document per file',
}

/** YAML 1.2 only, declarative only: a syntax error, a duplicate key, an anchor, an alias or a tag refuses the file. */
function syntaxErrors(
  doc: ReturnType<typeof parseDocument>,
  file: string,
  counter: LineCounter,
): WorkflowError[] {
  const errors: WorkflowError[] = doc.errors.map(error => ({
    file,
    line: error.linePos?.[0].line ?? 1,
    key: '',
    problem: (error.message.split('\n')[0] ?? '').replace(/ at line \d+, column \d+:?$/, ''),
    fix: SYNTAX_FIX[error.code] ?? 'correct the YAML syntax',
  }))
  const refuse = (offset: number, problem: string) =>
    errors.push({
      file,
      line: counter.linePos(offset).line,
      key: '',
      problem,
      fix: 'write the value in full, as plain YAML',
    })
  visit(doc, {
    Node(_key, node) {
      const start = node.range?.[0] ?? 0
      if (isAlias(node))
        refuse(start, `unsupported construct: alias *${node.source} is not allowed`)
      else if (node.anchor !== undefined)
        refuse(start, `unsupported construct: anchor &${node.anchor} is not allowed`)
      else if (node.tag !== undefined)
        refuse(start, `unsupported construct: tag ${node.tag} is not allowed`)
    },
  })
  return errors
}

type RawStep = Omit<Step, 'id' | 'kind' | 'steps' | 'prompt' | 'script' | 'inputs' | 'outputs'> & {
  kind?: Step['kind']
  script?: unknown
  prompt?: string | { text?: string; file?: string; at?: PromptPosition }
  inputs?: Record<string, unknown>
  outputs?: Record<string, unknown>
  steps?: Record<string, RawStep>
}

const normalizePrompt = (raw: NonNullable<RawStep['prompt']>): Prompt =>
  typeof raw === 'string'
    ? { text: raw, at: 'after' }
    : {
        ...(raw.text !== undefined && { text: raw.text }),
        ...(raw.file !== undefined && { file: raw.file }),
        at: raw.at ?? 'after',
      }

const PRIMITIVES = ['string', 'integer', 'boolean']

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A field, `type`, `[a, b]` or a schema of its own, as its schema; a list is an `enum`, checked with the rest. */
const shorthand = (value: unknown): JsonSchema | { problem: string; fix: string } =>
  Array.isArray(value)
    ? { enum: value }
    : isPlain(value)
      ? (value as JsonSchema)
      : typeof value === 'string' && PRIMITIVES.includes(value)
        ? ({ type: value } as JsonSchema)
        : {
            problem: `${JSON.stringify(value)} is not a type`,
            fix: `write one of ${PRIMITIVES.join(', ')}, a list of allowed values or a schema`,
          }

/**
 * What a step declares under `inputs` or `outputs` — shorthand fields (`name: type`, `name: [a, b]`,
 * all required) or a JSON Schema object — as the one JSON Schema object the package validates with.
 */
export function normalizeDeclared(
  raw: Record<string, unknown>,
  source: Pick<Workflow, 'file' | 'lines'>,
  path: Path,
): { readonly schema?: JsonSchema; readonly errors: readonly WorkflowError[] } {
  const at = (found: { path: Path; problem: string; fix: string }, skip = 0) =>
    errorAt(source, [...path, ...found.path.slice(skip)], found)
  if (isPlain(raw['properties']) || raw['type'] === 'object') {
    const required = Array.isArray(raw['required']) ? raw['required'] : []
    const errors = [
      ...subsetViolations(raw).map(found => at(found)),
      ...required
        .filter((name, index) => required.indexOf(name) !== index)
        .map(name =>
          at({
            path: ['required'],
            problem: `duplicate name '${String(name)}'`,
            fix: 'list each name once',
          }),
        ),
      ...(raw['type'] === undefined || raw['type'] === 'object'
        ? []
        : [
            at({
              path: ['type'],
              problem: 'a declaration is an object schema',
              fix: 'write type: object',
            }),
          ]),
    ]
    return errors.length > 0
      ? { errors }
      : { schema: { ...raw, type: 'object' } as JsonSchema, errors }
  }
  const fields = Object.entries(raw).map(([name, value]) => [name, shorthand(value)] as const)
  const bad = fields.flatMap(([name, one]) =>
    'problem' in one ? [at({ path: [name], problem: one.problem, fix: one.fix })] : [],
  )
  const schema: JsonSchema = {
    type: 'object',
    properties: Object.fromEntries(fields) as Record<string, JsonSchema>,
    required: fields.map(([name]) => name),
  }
  const errors = [
    ...bad,
    ...(bad.length > 0 ? [] : subsetViolations(schema).map(found => at(found, 1))),
  ]
  return errors.length > 0 ? { errors } : { schema, errors }
}

const parseStep =
  (source: Pick<Workflow, 'file' | 'lines'>, parent: Path) =>
  ([id, raw]: [string, RawStep]): Step => {
    const { steps, prompt, inputs, outputs, script, ...rest } = raw
    const path = [...parent, 'steps', id]
    const declared = (key: 'inputs' | 'outputs', value: RawStep['inputs']) =>
      value === undefined ? {} : { [key]: normalizeDeclared(value, source, [...path, key]).schema }
    return {
      ...rest,
      kind: rest.kind ?? 'generic',
      id,
      ...(prompt !== undefined && { prompt: normalizePrompt(prompt) }),
      ...(script !== undefined && {
        script: normalizeScript(script, source, [...path, 'script']).script,
      }),
      ...declared('inputs', inputs),
      ...declared('outputs', outputs),
      ...(steps !== undefined && { steps: Object.entries(steps).map(parseStep(source, path)) }),
    }
  }

/** A YAML source read under the package's strict rules: its value and the line of every key, or the syntax errors. */
export type StrictSource =
  | { readonly value: unknown; readonly lines: Lines; readonly errors: readonly [] }
  | {
      readonly value?: undefined
      readonly lines?: undefined
      readonly errors: readonly WorkflowError[]
    }

/** YAML 1.2, no anchors, tags or duplicate keys: the one reading every file of the package shares. */
export function parseStrict(text: string, file: string): StrictSource {
  const counter = new LineCounter()
  const doc = parseDocument(text, { version: '1.2', lineCounter: counter, merge: false })
  const syntax = syntaxErrors(doc, file, counter)
  if (syntax.length > 0) return { errors: syntax }
  return { value: doc.toJS(), lines: collectLines(doc.contents, [], counter), errors: [] }
}

/** The word limit of a prompt text, wherever it was read: the declaration or a file. */
export function promptLengthErrors(
  source: Pick<Workflow, 'file' | 'lines'>,
  path: Path,
  prompt: string,
): WorkflowError[] {
  if (firstWordBeyond(prompt, MAX_PROMPT_WORDS) === undefined) return []
  return [
    errorAt(source, path, {
      problem: `prompt exceeds ${MAX_PROMPT_WORDS} words`,
      fix: `shorten it to at most ${MAX_PROMPT_WORDS} words`,
    }),
  ]
}

function promptShapeErrors(
  source: Pick<Workflow, 'file' | 'lines'>,
  path: Path,
  raw: RawStep['prompt'],
  expanded: boolean,
): WorkflowError[] {
  if (raw === undefined) return []
  const at = [...path, 'prompt']
  if (typeof raw === 'string') return promptLengthErrors(source, at, raw)
  if (!expanded && raw.text !== undefined && raw.file !== undefined)
    return [
      errorAt(source, at, {
        problem: 'prompt has both text and file',
        fix: 'keep one of text or file',
      }),
    ]
  if (raw.text === undefined && raw.file === undefined)
    return [
      errorAt(source, at, { problem: 'prompt has neither text nor file', fix: 'add text or file' }),
    ]
  return raw.text === undefined ? [] : promptLengthErrors(source, [...at, 'text'], raw.text)
}

/** A script as a path string or `{file, args, timeout}`, in its one normalized form. */
export function normalizeScript(
  raw: unknown,
  source: Pick<Workflow, 'file' | 'lines'>,
  path: Path,
): { readonly script?: Script; readonly errors: readonly WorkflowError[] } {
  const found = violations(scriptSchema, raw).map(one =>
    errorAt(source, [...path, ...one.path], one),
  )
  if (found.length > 0) return { errors: found }
  const { file, args = [], timeout } = typeof raw === 'string' ? { file: raw } : (raw as Script)
  if (/\s/.test(file))
    return {
      errors: [
        errorAt(source, typeof raw === 'string' ? path : [...path, 'file'], {
          problem: 'inline scripts are not supported',
          fix: 'move it to a file',
        }),
      ],
    }
  return { script: { file, args, ...(timeout !== undefined && { timeout }) }, errors: [] }
}

/** What a step declares under `inputs`, `outputs` and `script` that its schema cannot check. */
function declarationErrors(
  steps: readonly (readonly [Path, RawStep])[],
  source: Pick<Workflow, 'file' | 'lines'>,
): readonly WorkflowError[] {
  return steps.flatMap(([path, step]) => [
    ...(['inputs', 'outputs'] as const).flatMap(key => {
      const raw = step[key]
      return raw === undefined ? [] : normalizeDeclared(raw, source, [...path, key]).errors
    }),
    ...(step.script === undefined
      ? []
      : normalizeScript(step.script, source, [...path, 'script']).errors),
  ])
}

/** The first two top-level steps neither of which waits for the other: they run concurrently (#705). */
function unorderedPair(steps: readonly Step[]): readonly [string, string] | undefined {
  for (const [i, a] of steps.entries())
    for (const b of steps.slice(i + 1))
      if (!ancestorsOf(a, steps).has(b.id) && !ancestorsOf(b, steps).has(a.id)) return [a.id, b.id]
  return undefined
}

function watchConcurrencyErrors(
  mode: string | undefined,
  steps: readonly Step[],
  source: Pick<Workflow, 'file' | 'lines'>,
): WorkflowError[] {
  const pair = mode === 'watch' ? unorderedPair(steps) : undefined
  if (pair === undefined) return []
  return [
    errorAt(source, ['supervisor', 'mode'], {
      problem: `mode watch supports one step at a time, but '${pair[0]}' and '${pair[1]}' can run together`,
      fix: 'chain them with needs, or use mode on-demand',
    }),
  ]
}

type RawWorkflow = Omit<Workflow, 'steps' | 'file' | 'lines'> & { steps: Record<string, RawStep> }

/** `prompt-at` was replaced by `prompt.at`: name the replacement instead of the generic unknown key. */
const legacyPromptAt = (source: Pick<Workflow, 'file' | 'lines'>, path: Path, step: unknown) =>
  typeof step === 'object' && step !== null && 'prompt-at' in step
    ? [
        errorAt(source, [...path, 'prompt-at'], {
          problem: 'prompt-at is no longer supported',
          fix: 'use prompt.at',
        }),
      ]
    : []

/** A step is either a typed step (`kind`) or an include (`uses`), never both and never neither. */
function kindOrUsesErrors(
  value: RawWorkflow,
  source: Pick<Workflow, 'file' | 'lines'>,
): WorkflowError[] {
  const check = (path: Path, step: RawStep | undefined) => {
    if (typeof step !== 'object' || step === null) return []
    const both = step.kind !== undefined && step.uses !== undefined
    const neither = step.kind === undefined && step.uses === undefined
    return both || neither
      ? [
          errorAt(source, path, {
            problem: both
              ? "a step declares both 'kind' and 'uses'"
              : "a step declares neither 'kind' nor 'uses'",
            fix: "write 'kind' for a step or 'uses' for an included workflow, not both",
          }),
        ]
      : []
  }
  return Object.entries(value.steps ?? {}).flatMap(([id, step]) => [
    ...check(['steps', id], step),
    ...Object.entries(step?.steps ?? {}).flatMap(([childId, child]) =>
      check(['steps', id, 'steps', childId], child),
    ),
  ])
}

function formErrors(
  value: RawWorkflow,
  source: Pick<Workflow, 'file' | 'lines'>,
  expanded: boolean,
): WorkflowError[] {
  const stepSchemaOf = expanded ? expandedStepSchema : stepSchema
  const known = (found: { readonly path: Path }) => found.path.at(-1) !== 'prompt-at'
  return [
    ...violations(expanded ? expandedWorkflowSchema : workflowSchemaV1, value)
      .filter(known)
      .map(found => errorAt(source, found.path, found)),
    ...nameError(value, source.file, source.lines),
    ...(expanded ? [] : kindOrUsesErrors(value, source)),
    ...Object.entries(value.steps ?? {}).flatMap(([id, step]) => [
      ...legacyPromptAt(source, ['steps', id], step),
      ...Object.entries(step?.steps ?? {}).flatMap(([childId, child]) => {
        const path = ['steps', id, 'steps', childId]
        return [
          ...legacyPromptAt(source, path, child),
          ...violations(stepSchemaOf, child)
            .filter(known)
            .map(found => errorAt(source, [...path, ...found.path], found)),
        ]
      }),
    ]),
  ]
}

/** The values a workflow's params take, and where a refusal about them is reported. */
export interface ParamBinding {
  readonly sources: ParamSources
  readonly where?: (name?: string) => BindAt
}

/** Resolve the params and substitute their markers before any validation. */
function bindParams(
  raw: unknown,
  source: Pick<Workflow, 'file' | 'lines'>,
  binding: ParamBinding | undefined,
): { value: unknown; errors: WorkflowError[] } {
  const declared = (raw as { params?: unknown } | null)?.params
  const errors = paramDeclarationErrors(declared, source)
  if (errors.length > 0) return { value: raw, errors }
  const where =
    binding?.where ??
    ((name?: string) => ({ source, path: name === undefined ? ['params'] : ['params', name] }))
  const resolved = resolveParams(
    (declared ?? {}) as ParamDeclarations,
    binding?.sources ?? {},
    where,
  )
  if (resolved.errors.length > 0) return { value: raw, errors: resolved.errors }
  return substituteParams(raw, resolved.values, source)
}

/** Only this opt-in skill has a default return budget. Validate explicit values as usual. */
function defaultResolutionLimit(value: RawWorkflow) {
  for (const step of Object.values(value?.steps ?? {})) {
    if (step?.skill === RESOLVE_CONFLICTS && isPlain(step.return) && !('max' in step.return))
      Object.assign(step.return, { max: 2 })
  }
}

function stopsOnFailure(step: Step) {
  return (
    (escalationAction(step.escalate?.failed) ?? step['on-failed']) !== 'continue' &&
    escalationAction(step.escalate?.blocked) !== 'continue' &&
    escalationAction(step.escalate?.['needs-decision']) !== 'continue'
  )
}

function matchesOnlyConflict(when: When | undefined, id: string) {
  if (when?.output !== `${id}.result` || Object.keys(when).length !== 2) return false
  const values = Array.isArray(when.is) ? when.is : [when.is]
  return values.length === 1 && values[0] === 'conflict'
}

function resolutionErrors(steps: Step[], source: Pick<Workflow, 'file' | 'lines'>) {
  return steps.flatMap((step, index) => {
    if (step.skill !== RESOLVE_CONFLICTS) return []
    const align = steps[index - 1]
    if (align && validResolution(align, step, steps.slice(0, index))) return []
    return [
      errorAt(source, ['steps', step.id], {
        problem:
          'conflict resolution requires an alignment conflict and a bounded return through review and gates',
        fix: 'place the resolver after alignment, match only conflict, stop on failure and return to the same review loop with on-max: escalate and an unconditional gate before alignment',
      }),
    ]
  })
}

function validResolution(align: Step, step: Step, steps: readonly Step[]) {
  if (align.skill !== ALIGN_PR || !matchesOnlyConflict(step.when, align.id)) return false
  if (![align, step].every(one => one.kind === 'generic' && stopsOnFailure(one))) return false
  const loop = steps.find(one => one.id === step.return?.step)
  return (
    step.return?.['on-max'] === 'escalate' &&
    loop !== undefined &&
    loop.id === align.return?.step &&
    alwaysReviews(loop) &&
    alwaysGates(loop, align, steps)
  )
}

function alwaysReviews(loop: Step) {
  const review = loop.steps?.find(child => child.id === untilStep(loop))
  return review?.kind === 'review' && !review.when
}

function alwaysGates(loop: Step, align: Step, steps: readonly Step[]) {
  const beforeAlign = ancestorsOf(align, steps)
  return steps.some(
    gate =>
      gate.kind === 'gate' &&
      !gate.when &&
      beforeAlign.has(gate.id) &&
      ancestorsOf(gate, steps).has(loop.id),
  )
}

/** Parses one workflow file: a typed `Workflow`, or every error found, each with file, line, key and fix. */
export function parseWorkflow(
  text: string,
  file: string,
  expanded = false,
  binding?: ParamBinding,
): ParsedWorkflow {
  const source = parseStrict(text, file)
  if (source.lines === undefined) return { errors: source.errors }
  const { lines } = source
  const bound = expanded
    ? { value: source.value, errors: [] }
    : bindParams(source.value, { file, lines }, binding)
  if (bound.errors.length > 0) return { errors: bound.errors }
  const value = bound.value as RawWorkflow
  defaultResolutionLimit(value)
  const errors = formErrors(value, { file, lines }, expanded)
  if (errors.length > 0) return { errors }
  const stepsWithPaths = Object.entries(value.steps).flatMap(([id, step]) => [
    [['steps', id], step] as const,
    ...Object.entries(step.steps ?? {}).map(
      ([childId, child]) => [['steps', id, 'steps', childId], child] as const,
    ),
  ])
  const undeclared = stepsWithPaths
    .filter(
      ([, step]) => step.alias !== undefined && !Object.hasOwn(value.aliases ?? {}, step.alias),
    )
    .map(([path, step]) =>
      errorAt({ file, lines }, [...path, 'alias'], {
        problem: `alias '${String(step.alias)}' is not declared in aliases`,
        fix: `declare ${String(step.alias)} under aliases, or cite a declared alias`,
      }),
    )
  const longPrompts = stepsWithPaths.flatMap(([path, step]) =>
    promptShapeErrors({ file, lines }, path, step.prompt, expanded),
  )
  const steps = Object.entries(value.steps).map(parseStep({ file, lines }, []))
  const watch = watchConcurrencyErrors(value.supervisor?.mode, steps, { file, lines })
  const late = [
    ...resolutionErrors(steps, { file, lines }),
    ...undeclared,
    ...longPrompts,
    ...declarationErrors(stepsWithPaths, { file, lines }),
    ...watch,
  ]
  if (late.length > 0) return { errors: late }

  return { workflow: { ...value, steps, file, lines }, errors: [] }
}
