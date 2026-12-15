import { basename, extname } from 'node:path'
import { isAlias, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument, visit } from 'yaml'
import { STEP_STATUSES } from '../kinds/kind'
import { ORDER_KEYS, type CardSelection } from '../select'
import { violations, type JsonSchema, type Path } from '../schema'

/** The step kinds of grammar v1. A kind's contract lives in `kinds/`. */
export const KIND_NAMES = [
  'implement',
  'review',
  'fix',
  'generic',
  'gate',
  'approval',
  'merge',
  'refine-story',
  'plan-tasks',
  'classify',
  'brainstorm',
] as const
/** A shipped kind name or, since ADR-032's amendment, the name of a project kind (`kinds/<name>.yaml`). */
export type KindName = string
export type ShippedKindName = (typeof KIND_NAMES)[number]

const CONTEXT_MODES = ['fresh', 'handoff', 'resume'] as const
export type ContextMode = (typeof CONTEXT_MODES)[number]
const PROMPT_POSITIONS = ['before', 'with', 'after'] as const
export type PromptPosition = (typeof PROMPT_POSITIONS)[number]
const MAX_PROMPT_WORDS = 300

/** The start of the first word beyond the limit, if any. Whitespace separates words. */
export function firstWordBeyond(text: string, limit: number): number | undefined {
  let words = 0
  for (const word of text.matchAll(/\S+/g)) {
    if (words === limit) return word.index
    words++
  }
  return undefined
}

/** The macrostates of a card, as the adopted state mapping names them. */
export const CARD_STATES = ['Draft', 'Ready', 'In Progress', 'Review', 'Done'] as const
export type CardState = (typeof CARD_STATES)[number]

const isRefinement = (kind: KindName | 'loop') => kind === 'refine-story' || kind === 'plan-tasks'

/** The card state a step sets, and when: Ready and Done as the step ends `ok`, the others as it starts. */
export function cardStateOf(step: {
  readonly kind: KindName | 'loop'
  readonly state?: CardState | 'none'
}): { readonly state: CardState; readonly when: 'start' | 'end' } | undefined {
  // A loop has no kind of its own: its inner steps set the state.
  const defaults: Partial<Record<KindName | 'loop', CardState>> = {
    implement: 'In Progress',
    fix: 'In Progress',
    review: 'Review',
    merge: 'Done',
    'refine-story': 'Ready',
    'plan-tasks': 'Ready',
  }
  const state = step.state ?? defaults[step.kind]
  return state === undefined || state === 'none'
    ? undefined
    : {
        state,
        when: isRefinement(step.kind) || state === 'Ready' || state === 'Done' ? 'end' : 'start',
      }
}

/** The board transition that must be confirmed before the step can record success. */
export function cardStateToConfirm(step: Parameters<typeof cardStateOf>[0]): CardState | undefined {
  const state = cardStateOf(step)?.state
  return state === 'Ready' || isRefinement(step.kind) ? state : undefined
}

/** A step id names a directory of the run and a row of the output: lower-case, digits and hyphens. */
export const STEP_ID = '^[a-z][a-z0-9-]*$'
/** A case-sensitive skill name, with an optional engine namespace. */
export const SKILL_NAME = '^[A-Za-z0-9][A-Za-z0-9:._-]*$'

/** Engine, model and effort of a step; each is resolved on its own. */
export interface Entry {
  readonly engine?: string
  readonly model?: string
  readonly effort?: string
}

const text = { type: 'string' } as const
export const skillNameSchema = { ...text, pattern: SKILL_NAME }

/** A card assignment directive or an explicit login. */
export type Assignment = string
export const assignmentSchema: JsonSchema = {
  type: 'string',
  pattern: '^[A-Za-z0-9][A-Za-z0-9_-]*(?:\\[bot\\])?$',
  description:
    'Use `me` for the runner, a login, `none` to keep the assignee, or `unassign` to clear it.',
}

export const entrySchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { engine: text, model: text, effort: text },
}

/** The card facts a `when` reads, same form as `select.filter`; or the output of an earlier step. */
export interface When {
  readonly has?: readonly string[]
  readonly lacks?: readonly string[]
  readonly status?: readonly string[]
  readonly assignee?: readonly string[]
  /** `<step>.<name>`: an output of an earlier step, matched against `is`. */
  readonly output?: string
  readonly is?: readonly unknown[]
}

/** `<step>.<name>` or `<loop>/<step>.<name>`. */
const OUTPUT_REF = '^[a-z][a-z0-9-]*(/[a-z][a-z0-9-]*)?\\.[A-Za-z][A-Za-z0-9]*$'
const names = { type: 'array', items: text } as const
export const selectSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    filter: {
      type: 'object',
      additionalProperties: false,
      properties: {
        has: names,
        lacks: names,
        status: { ...names, items: { enum: CARD_STATES } },
        assignee: text,
      },
    },
    order: { type: 'array', items: { enum: ORDER_KEYS } },
  },
}

const reason = { type: 'string', pattern: '\\S' } as const
export const whenSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    has: names,
    lacks: names,
    status: names,
    assignee: names,
    output: { type: 'string', pattern: OUTPUT_REF },
    is: { type: 'array' },
  },
}

const ESCALATION_STATUSES = [
  ...STEP_STATUSES.filter(status => status !== 'ok'),
  'exhausted',
] as const
const ESCALATION_ACTIONS = ['stop', 'continue'] as const
export type EscalationStatus = (typeof ESCALATION_STATUSES)[number]
export type EscalationAction = (typeof ESCALATION_ACTIONS)[number]
export type EscalationRule =
  | EscalationAction
  | { readonly do: EscalationAction; readonly comment: string }

export const escalationAction = (rule: EscalationRule | undefined): EscalationAction | undefined =>
  typeof rule === 'string' ? rule : rule?.do

const action = { enum: ESCALATION_ACTIONS }
const escalationRule: JsonSchema = {
  anyOf: [
    action,
    {
      type: 'object',
      required: ['do', 'comment'],
      additionalProperties: false,
      properties: { do: action, comment: text },
    },
  ],
}

const loopLimit = { type: 'integer', minimum: 1 } as const
const loopLimitAction = { enum: ['escalate', 'fail'] } as const
const loopConditions: JsonSchema = {
  type: 'array',
  items: {
    anyOf: [
      {
        type: 'object',
        additionalProperties: false,
        required: ['when', 'do'],
        properties: {
          do: { enum: ['complete', 'escalate'] },
          when: {
            type: 'object',
            additionalProperties: false,
            required: ['output', 'equals'],
            properties: {
              output: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9]*$' },
              equals: {
                anyOf: [
                  { type: 'string' },
                  { type: 'integer' },
                  { type: 'boolean' },
                  { const: null },
                ],
              },
            },
          },
        },
      },
      {
        type: 'object',
        additionalProperties: false,
        required: ['prompt', 'do'],
        properties: {
          do: { enum: ['complete', 'escalate'] },
          prompt: { type: 'string', pattern: '\\S' },
        },
      },
    ],
  },
}
const untilSchema = (pattern: string): JsonSchema => ({
  anyOf: [
    { type: 'string', pattern },
    {
      type: 'object',
      additionalProperties: false,
      required: ['step', 'condition', 'max', 'on-max'],
      properties: {
        step: { type: 'string', pattern },
        max: loopLimit,
        'on-max': loopLimitAction,
        condition: loopConditions,
      },
    },
  ],
})

const promptObjectSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', pattern: '\\S' },
    file: { type: 'string', pattern: '\\S' },
    at: {
      enum: PROMPT_POSITIONS,
      description: 'Placement relative to the skill invocation. Defaults to `after`.',
    },
  },
}

export const scriptSchema: JsonSchema = {
  anyOf: [
    { type: 'string' },
    {
      type: 'object',
      additionalProperties: false,
      required: ['file'],
      properties: {
        file: { type: 'string', pattern: '\\S' },
        args: { type: 'array', items: { type: 'string' } },
        timeout: { type: 'integer', minimum: 1 },
      },
    },
  ],
}

export const stepSchema: JsonSchema = {
  type: 'object',
  required: ['kind'],
  additionalProperties: false,
  properties: {
    kind: {
      type: 'string',
      pattern: STEP_ID,
      description:
        'What the step does and what it returns: a shipped kind, `loop`, or a project kind.',
    },
    skill: {
      ...skillNameSchema,
      description: 'The skill that runs. Optional for a typed kind, required for `generic`.',
    },
    args: {
      type: 'object',
      propertyNames: { pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' },
      additionalProperties: { type: 'string' },
      description: 'Text arguments passed to the skill.',
    },
    interactive: {
      type: 'boolean',
      description:
        'Run this step in the session conversation. Headless runs park when they reach it. Defaults to the kind contract. Set it on loop children and included steps.',
    },
    each: { enum: ['cards'], description: 'Run the step for each card from an earlier step.' },
    context: {
      enum: CONTEXT_MODES,
      description:
        'How the step receives context from its predecessor. Defaults to the kind contract.',
    },
    prompt: {
      anyOf: [{ type: 'string' }, promptObjectSchema],
      description: `Instructions for the step, up to ${MAX_PROMPT_WORDS} words: literal text, {text, at} or {file, at}; at is before, with or after (default) the skill invocation.`,
    },
    when: {
      ...whenSchema,
      description:
        'Runs the step only when the card matches (`has`, `lacks`, `status`, `assignee`; AND between keys, any-of inside a list), or when `output` of an earlier step is one of `is`. Else the step is `skipped`.',
    },
    uses: {
      type: 'string',
      description: 'An included workflow whose steps replace this entry.',
    },
    with: { type: 'object', description: 'Options of the step; the kind declares the keys.' },
    gates: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Optional validation the host runs after the step ends `ok`: a registry key, `target:<name>` or `command:<shell line>`. A red one fails the step. Absent = none.',
    },
    'timeout-minutes': {
      type: 'integer',
      minimum: 1,
      // The host's timer uses a signed 32-bit millisecond delay.
      maximum: Math.floor((2 ** 31 - 1) / 60_000),
      description: 'Agent process timeout in minutes. Absent = the run timeout.',
    },
    retries: {
      type: 'integer',
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
      description: 'Additional attempts after an agent process fault. Absent = 0.',
    },
    'on-failed': {
      ...action,
      description:
        'Shorthand for `escalate.failed`. `stop` (default) stops the run; `continue` records the failure and runs the next step.',
    },
    escalate: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(ESCALATION_STATUSES.map(status => [status, escalationRule])),
      description:
        'Rules for non-success statuses. `failed` uses `on-failed` or stops by default; `blocked` and `needs-decision` stop by default. A loop accepts only `exhausted` and uses `on-max` when the rule is absent.',
    },
    'on-resume': {
      type: 'object',
      required: ['reason', 'step'],
      additionalProperties: false,
      properties: { reason, step: { type: 'string', pattern: STEP_ID } },
      description:
        'On resume after this step failed with the given reason, refresh the linked PR head and replay from the named earlier step.',
    },
    return: {
      type: 'object',
      required: ['step', 'max', 'on-max'],
      additionalProperties: false,
      properties: {
        step: { type: 'string', pattern: STEP_ID },
        max: { type: 'integer', minimum: 1 },
        'on-max': loopLimitAction,
        unchanged: { type: 'string', pattern: STEP_ID },
      },
    },
    needs: {
      type: 'array',
      items: { type: 'string', pattern: STEP_ID },
      description:
        'The earlier steps this one waits for. Absent: the previous step in file order. `[]`: no dependency.',
    },
    alias: { type: 'string', description: 'The alias, declared in `aliases`, the step runs with.' },
    state: {
      enum: [...CARD_STATES, 'none'],
      description:
        "The card's board state the host sets for the step (a macrostate), or `none`; overrides the kind's default.",
    },
    assign: assignmentSchema,
    until: untilSchema(STEP_ID),
    max: { type: 'integer', minimum: 1 },
    'on-max': {
      enum: ['escalate', 'fail'],
      description:
        'Legacy loop exhaustion rule. `escalate` parks the run, like `escalate.exhausted: stop`. `fail` fails the run and must stand alone. Supply this key or `escalate.exhausted`.',
    },
    steps: {
      type: 'object',
      minProperties: 1,
      propertyNames: { pattern: STEP_ID },
      additionalProperties: {},
    },
  },
}

const WORKFLOW_OUTPUT_PROPERTIES = { from: { type: 'string', pattern: STEP_ID } } as const

/** Grammar v1 as JSON Schema. Execution order is the order of `steps` in the file. */
export const TELEMETRY_DIRECTORY_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$(?![\\s\\S])'

export const workflowSchemaV1: JsonSchema = {
  type: 'object',
  required: ['version', 'name', 'steps'],
  additionalProperties: false,
  properties: {
    version: { const: 1, description: 'The grammar version.' },
    name: { type: 'string', description: 'Equals the file name without its extension.' },
    select: selectSchema,
    description: { type: 'string' },
    telemetryDirectory: {
      type: 'string',
      pattern: TELEMETRY_DIRECTORY_PATTERN,
      description: 'Optional directory name below the working telemetry area.',
    },
    outputs: {
      type: 'object',
      required: Object.keys(WORKFLOW_OUTPUT_PROPERTIES),
      additionalProperties: false,
      properties: WORKFLOW_OUTPUT_PROPERTIES,
    },
    aliases: {
      type: 'object',
      propertyNames: { pattern: STEP_ID },
      additionalProperties: entrySchema,
      description: 'The aliases the steps cite, each with its default engine, model and effort.',
    },
    assign: assignmentSchema,
    supervisor: {
      type: 'object',
      required: ['uses', 'mode', 'on'],
      additionalProperties: false,
      properties: {
        uses: { type: 'string' },
        mode: { enum: ['on-demand', 'watch'] },
        on: {
          type: 'array',
          items: { enum: ['blocked', 'needs-decision', 'failed', 'exhausted', 'stall'] },
        },
      },
    },
    steps: {
      type: 'object',
      minProperties: 1,
      propertyNames: { pattern: STEP_ID },
      additionalProperties: stepSchema,
      description: 'The steps, by id.',
    },
  },
}

const expandedId = `${STEP_ID.slice(0, -1)}(/[a-z][a-z0-9-]*)*$`
export const expandedStepSchema: JsonSchema = {
  ...stepSchema,
  properties: {
    ...stepSchema.properties,
    'assign-source': text,
    'each-group': { type: 'string', pattern: expandedId },
    needs: { type: 'array', items: { type: 'string', pattern: expandedId } },
    when: {
      ...whenSchema,
      properties: {
        ...whenSchema.properties,
        output: { type: 'string', pattern: `${expandedId.slice(0, -1)}\\.[A-Za-z][A-Za-z0-9]*$` },
      },
    },
    'on-resume': {
      ...stepSchema.properties?.['on-resume'],
      properties: { reason, step: { type: 'string', pattern: expandedId } },
    },
    return: {
      ...stepSchema.properties?.['return'],
      properties: {
        ...(stepSchema.properties?.['return'] as JsonSchema).properties,
        step: { type: 'string', pattern: expandedId },
        unchanged: { type: 'string', pattern: expandedId },
      },
    },
    until: untilSchema(expandedId),
    steps: { ...stepSchema.properties?.['steps'], propertyNames: { pattern: expandedId } },
  },
}

const expandedWorkflowSchema: JsonSchema = {
  ...workflowSchemaV1,
  properties: {
    ...workflowSchemaV1.properties,
    steps: {
      ...workflowSchemaV1.properties?.['steps'],
      propertyNames: { pattern: expandedId },
      additionalProperties: expandedStepSchema,
    },
  },
}

/** The top-level steps a step waits for: its `needs`, else the previous step in file order. */
export function dependenciesOf(step: Step, steps: readonly Step[]): readonly string[] {
  if (step.needs !== undefined) return step.needs
  // Matched by id: callers may hold a step parsed from another copy of the same workflow.
  const index = steps.findIndex(one => one.id === step.id)
  return index > 0 ? [steps[index - 1]?.id ?? ''] : []
}

/** The top-level steps a step transitively waits for. */
export function ancestorsOf(step: Step, steps: readonly Step[]): ReadonlySet<string> {
  const seen = new Set<string>()
  const pending = [...dependenciesOf(step, steps)]
  for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
    if (seen.has(id)) continue
    seen.add(id)
    const one = steps.find(item => item.id === id)
    if (one !== undefined) pending.push(...dependenciesOf(one, steps))
  }
  return seen
}

/** A refusal: where in which file, what is wrong, and what to write instead. */
export interface WorkflowError {
  readonly file: string
  readonly line: number
  /** The dotted key the error is about; empty for a whole-document error. */
  readonly key: string
  readonly problem: string
  readonly fix: string
}

/** A prompt in its one normalized form; validation resolves `file` into `text`. */
export interface Prompt {
  readonly text?: string
  readonly file?: string
  readonly at: PromptPosition
}

/** An executable script in its one normalized form. */
export interface Script {
  readonly file: string
  readonly args: readonly string[]
  readonly timeout?: number
}

export interface Step {
  readonly id: string
  readonly kind: KindName | 'loop'
  readonly skill?: string
  readonly args?: Readonly<Record<string, string>>
  readonly interactive?: boolean
  readonly each?: 'cards'
  /** Internal boundary of an expanded fan-out include. */
  readonly 'each-group'?: string
  readonly context?: ContextMode
  readonly prompt?: Prompt
  /** An included workflow. */
  readonly uses?: string
  readonly with?: Readonly<Record<string, unknown>>
  /** Validation the host runs after the step ends `ok`. */
  readonly gates?: readonly string[]
  readonly when?: When
  readonly 'timeout-minutes'?: number
  readonly retries?: number
  readonly 'on-failed'?: EscalationAction
  readonly escalate?: Readonly<Partial<Record<EscalationStatus, EscalationRule>>>
  readonly 'on-resume'?: { readonly reason: string; readonly step: string }
  readonly return?: {
    readonly step: string
    readonly max: number
    readonly 'on-max': 'escalate' | 'fail'
    readonly unchanged?: string
  }
  /** One of the workflow's `aliases`: what a configuration sets for the step. */
  readonly alias?: string
  /** The card's board state the host sets for the step; `none` sets nothing. */
  readonly state?: CardState | 'none'
  readonly assign?: Assignment
  /** The original declaration of an assignment inherited through an include. */
  readonly 'assign-source'?: WorkflowAssignmentSource
  /** The earlier steps this one waits for; absent: the previous step in file order. */
  readonly needs?: readonly string[]
  readonly until?: string | LoopUntil
  readonly max?: number
  readonly 'on-max'?: 'escalate' | 'fail'
  readonly steps?: readonly Step[]
}

export type LoopCondition = {
  readonly do: 'complete' | 'escalate'
} & (
  | {
      readonly when: { readonly output: string; readonly equals: string | number | boolean | null }
    }
  | { readonly prompt: string }
)

export interface LoopUntil {
  readonly step: string
  readonly condition: readonly LoopCondition[]
  readonly max: number
  readonly 'on-max': 'escalate' | 'fail'
}

export const untilStep = (step: Step) =>
  typeof step.until === 'string' ? step.until : step.until?.step

export const untilMax = (step: Step) => (typeof step.until === 'object' ? step.until.max : step.max)
export const untilOnMax = (step: Step) =>
  typeof step.until === 'object' ? step.until['on-max'] : step['on-max']

export interface Workflow {
  readonly version: 1
  readonly name: string
  readonly select?: CardSelection
  readonly description?: string
  readonly telemetryDirectory?: string
  readonly outputs?: { readonly from: string }
  /** The declared aliases, each with its defaults. */
  readonly aliases?: Readonly<Record<string, Entry>>
  readonly assign?: Assignment
  readonly supervisor?: {
    readonly uses: string
    readonly mode: string
    readonly on: readonly string[]
  }
  /** In file order: the execution order. */
  readonly steps: readonly Step[]
  readonly file: string
  /** Line of every key and list item, by JSON-encoded path. Read through `errorAt`. */
  readonly lines: Readonly<Record<string, number>>
}

/** Loop children have run-wide ids; the loop itself stays addressable for configuration. */
export const addressedSteps = (workflow: Workflow): readonly Step[] =>
  workflow.steps.flatMap(step => [
    step,
    ...(step.steps ?? []).map(child => ({ ...child, id: `${step.id}/${child.id}` })),
  ])

type WorkflowAssignmentSource =
  | 'workflow.assign'
  | `steps.${string}.assign`
  | `workflows.${string}.assign`

export interface ResolvedAssignment {
  readonly value: Assignment
  readonly source:
    | WorkflowAssignmentSource
    | 'configuration.assign'
    | `configuration.steps.${string}.assign`
    | 'default'
}

interface AssignmentOverrides {
  readonly assign?: Assignment
  readonly steps?: Readonly<Record<string, Pick<Step, 'assign'>>>
}

function configuredAssignment(
  configuration: AssignmentOverrides | undefined,
  ids: readonly string[],
): ResolvedAssignment | undefined {
  if (configuration === undefined) return undefined
  for (const id of ids) {
    const value = configuration.steps?.[id]?.assign
    if (value !== undefined) return { value, source: `configuration.steps.${id}.assign` }
  }
  return configuration.assign === undefined
    ? undefined
    : { value: configuration.assign, source: 'configuration.assign' }
}

function stepAssignment(step?: Step): ResolvedAssignment | undefined {
  return step?.assign === undefined
    ? undefined
    : { value: step.assign, source: step['assign-source'] ?? `steps.${step.id}.assign` }
}

/** Assignment for a runnable step, using its run-wide id for loop children. */
export function assignmentFor(
  workflow: Workflow,
  step: Step,
  configuration?: AssignmentOverrides,
): ResolvedAssignment | undefined {
  const loop = workflow.steps.find(
    candidate => candidate.kind === 'loop' && step.id.startsWith(`${candidate.id}/`),
  )
  return (
    configuredAssignment(configuration, loop === undefined ? [step.id] : [step.id, loop.id]) ??
    stepAssignment(step) ??
    stepAssignment(loop) ??
    (workflow.assign === undefined
      ? undefined
      : { value: workflow.assign, source: 'workflow.assign' }) ??
    (step.kind === 'implement' ? { value: 'me', source: 'default' } : undefined)
  )
}

export type ParsedWorkflow =
  | { readonly workflow: Workflow; readonly errors: readonly [] }
  | { readonly workflow?: undefined; readonly errors: readonly WorkflowError[] }

export const formatError = (error: WorkflowError): string =>
  `${error.file}:${String(error.line)}: ${error.key === '' ? '' : `${error.key}: `}${error.problem} — fix: ${error.fix}`

export type Lines = Readonly<Record<string, number>>
/** The line of `path`, or of its nearest ancestor present in the file. */
function lineAt(lines: Lines, path: Path): number {
  for (let length = path.length; length > 0; length--) {
    const line = lines[JSON.stringify(path.slice(0, length))]
    if (line !== undefined) return line
  }
  return 1
}

/** A positioned error about `path` of `workflow`'s file. */
export function errorAt(
  source: Pick<Workflow, 'file' | 'lines'>,
  path: Path,
  message: { readonly problem: string; readonly fix: string },
): WorkflowError {
  const { problem, fix } = message
  return { file: source.file, line: lineAt(source.lines, path), key: path.join('.'), problem, fix }
}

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
      if (isAlias(node)) refuse(start, `alias *${node.source} is not allowed`)
      else if (node.anchor !== undefined) refuse(start, `anchor &${node.anchor} is not allowed`)
      else if (node.tag !== undefined) refuse(start, `tag ${node.tag} is not allowed`)
    },
  })
  return errors
}

export function nameError(
  value: { name?: unknown } | null,
  file: string,
  lines: Lines,
): WorkflowError[] {
  const expected = basename(file, extname(file))
  if (typeof value?.name !== 'string' || value.name === expected) return []
  return [
    errorAt({ file, lines }, ['name'], {
      problem: `name '${value.name}' differs from the file name '${expected}'`,
      fix: `write name: ${expected}`,
    }),
  ]
}

type RawStep = Omit<Step, 'id' | 'steps' | 'prompt'> & {
  prompt?: string | { text?: string; file?: string; at?: PromptPosition }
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

const parseStep = ([id, raw]: [string, RawStep]): Step => {
  const { steps, prompt, ...rest } = raw
  return {
    ...rest,
    id,
    ...(prompt !== undefined && { prompt: normalizePrompt(prompt) }),
    ...(steps !== undefined && { steps: Object.entries(steps).map(parseStep) }),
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

/** Parses one workflow file: a typed `Workflow`, or every error found, each with file, line, key and fix. */
export function parseWorkflow(text: string, file: string, expanded = false): ParsedWorkflow {
  const source = parseStrict(text, file)
  if (source.lines === undefined) return { errors: source.errors }
  const { lines } = source
  const value = source.value as RawWorkflow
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
  const steps = Object.entries(value.steps).map(parseStep)
  const watch = watchConcurrencyErrors(value.supervisor?.mode, steps, { file, lines })
  const late = [...undeclared, ...longPrompts, ...watch]
  if (late.length > 0) return { errors: late }

  return { workflow: { ...value, steps, file, lines }, errors: [] }
}
