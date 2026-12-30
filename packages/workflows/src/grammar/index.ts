import { basename, extname } from 'node:path'
import { STEP_STATUSES } from '../kinds/kind'
import { ORDER_KEYS, type CardSelection } from '../select'
import { type JsonSchema, type Path } from '../schema'
import { type When, whenSchema } from './when'

export { type When, whenSchema }

/** The step kinds of grammar v1. A kind's contract lives in `kinds/`. */
export const KIND_NAMES = [
  'implement',
  'review',
  'fix',
  'generic',
  'gate',
  'approval',
  'merge',
  'labels',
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
export const MAX_PROMPT_WORDS = 300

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
        timeout: {
          type: 'integer',
          minimum: 1,
          description: 'Seconds the script may run. Default 600.',
        },
      },
    },
  ],
}

export const stepSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: {
      type: 'string',
      pattern: STEP_ID,
      description:
        'What the step does and what it returns: a shipped kind, `loop`, or a project kind. Exactly one of `kind` and `uses`.',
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
        'Runs the step only when the condition is true; false or unknown skips it. A condition is `all`/`any` (lists), `not`, card keys (`has`, `lacks`, `status`, `assignee`; AND between keys, any-of inside a list), or `output` of an earlier step with one operator (`is`, `gt`, `gte`, `lt`, `lte`, `exists`). A missing output is unknown.',
    },
    script: {
      ...scriptSchema,
      description:
        'A script the host runs instead of an agent: a path or {file, args, timeout}. It receives JSON {context, inputs} on stdin and prints one JSON object of outputs on stdout.',
    },
    inputs: {
      type: 'object',
      description:
        'Data the step reads: `<step>.<field>[.<nested>]` or a launch argument, each with a type (`string`, `integer`, `boolean`) or a list of allowed values; or a JSON Schema object. Fields listed in the shorthand are required.',
    },
    outputs: {
      type: 'object',
      description:
        "Fields the step returns besides its kind's, in the same forms as `inputs`. A name equal to a kind field or to `status`, `summary`, `reason`, `handoff` is refused.",
    },
    uses: {
      type: 'string',
      description:
        'An included workflow whose steps replace this entry; write it instead of `kind`, never with it. `when` on an include is decided once for the whole group: only `true` runs it, false or unknown skips every included step.',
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
        'The earlier steps this one waits for. Absent: the previous step in file order. `[]`: drops only that implicit wait; steps read through `inputs` or `when` are always waited for.',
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
    params: {
      type: 'object',
      description:
        'Typed parameters (string, number, boolean) with an optional default; one without a default is required. Written `${params.<name>}` in text, options, conditions, `uses`, skill and file paths; `$${` is a literal `${`.',
    },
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
  required: ['kind'],
  properties: {
    ...stepSchema.properties,
    'assign-source': text,
    'each-group': { type: 'string', pattern: expandedId },
    entry: { type: 'boolean' },
    group: { type: 'string', pattern: expandedId },
    needs: { type: 'array', items: { type: 'string', pattern: expandedId } },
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

export const expandedWorkflowSchema: JsonSchema = {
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

/** Where a dependency comes from: declared in `needs`, read from `inputs`/`when`, or the previous step. */
export type EdgeSource = 'explicit' | 'inferred' | 'implicit'

export interface Edge {
  readonly from: string
  readonly to: string
  readonly source: EdgeSource
}

const referencedStep = (name: string) => name.split('.')[0]?.split('/')[0] ?? ''

/** Step ids a step reads through `<step>.<field>` inputs and `when.output`, loop children included. */
const referencedSteps = (step: Step): string[] => [
  ...Object.keys(step.inputs?.properties ?? {})
    .filter(name => name.includes('.'))
    .map(referencedStep),
  ...(step.when?.output === undefined ? [] : [referencedStep(step.when.output)]),
  ...(step.steps ?? []).flatMap(referencedSteps).filter(id => id !== step.id),
]

/**
 * The top-level steps a step waits for, each once: `needs` (explicit), the steps it reads
 * (inferred), and the previous step in file order unless `needs` is set (implicit). A step found
 * several ways keeps the strongest source.
 */
export function edgesOf(step: Step, steps: readonly Step[]): readonly Edge[] {
  const known = new Set(steps.map(one => one.id))
  // Matched by id: callers may hold a step parsed from another copy of the same workflow.
  const index = steps.findIndex(one => one.id === step.id)
  const found: [string, EdgeSource][] = [
    ...(step.needs ?? []).map((id): [string, EdgeSource] => [id, 'explicit']),
    ...referencedSteps(step)
      .filter(id => known.has(id))
      .map((id): [string, EdgeSource] => [id, 'inferred']),
    ...(step.needs === undefined && index > 0
      ? [[steps[index - 1]?.id ?? '', 'implicit'] as [string, EdgeSource]]
      : []),
  ]
  const edges = new Map<string, Edge>()
  for (const [from, source] of found)
    if (!edges.has(from)) edges.set(from, { from, to: step.id, source })
  return [...edges.values()]
}

/** Every edge of a workflow's top-level steps. */
export const workflowEdges = (steps: readonly Step[]): readonly Edge[] =>
  steps.flatMap(step => edgesOf(step, steps))

/** The top-level steps a step waits for. */
export const dependenciesOf = (step: Step, steps: readonly Step[]): readonly string[] =>
  edgesOf(step, steps).map(edge => edge.from)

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
  /** Internal: the decision step of a conditional include, settled `ok` when its `when` is true. */
  readonly entry?: boolean
  /** Internal: the entry step of the conditional include this step belongs to. */
  readonly group?: string
  readonly context?: ContextMode
  readonly prompt?: Prompt
  /** A script the host runs in place of an agent. */
  readonly script?: Script
  /** The data the step reads, as a JSON Schema object: keys are `<step>.<field>[.<nested>]` or launch arguments. */
  readonly inputs?: JsonSchema
  /** The fields the step returns besides its kind's, as a JSON Schema object. */
  readonly outputs?: JsonSchema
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

export const includedAliasKeys = Symbol('includedAliasKeys')
export const FROZEN_INCLUDED_ALIASES = '# pair:included-aliases '

export interface Workflow {
  readonly version: 1
  readonly name: string
  readonly select?: CardSelection
  readonly description?: string
  readonly telemetryDirectory?: string
  readonly outputs?: { readonly from: string }
  /** The declared aliases, each with its defaults. */
  readonly aliases?: Readonly<Record<string, Entry>>
  /** Scoped alias keys added by expansion. Older frozen workflows omit this provenance. */
  readonly [includedAliasKeys]?: readonly string[]
  readonly assign?: Assignment
  /** The declared params; their markers are already substituted. */
  readonly params?: Readonly<Record<string, { readonly type: string; readonly default?: unknown }>>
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
    ...(step.steps ?? []).map(child => ({
      ...child,
      id: `${step.id}/${child.id}`,
      ...(child.group
        ? { group: `${step.id}/${child.group}` }
        : step.group && { group: step.group }),
    })),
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
