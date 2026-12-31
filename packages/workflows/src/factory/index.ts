import {
  addressedSteps,
  CARD_STATES,
  errorAt,
  formatError,
  STEP_ID,
  type Lines,
  type Workflow,
  type WorkflowError,
} from '../grammar'
import { parseStrict } from '../grammar/parse'
import type { Configuration } from '../configuration'
import { violations, type JsonSchema, type Path } from '../schema'
import { effectiveFactorySelection, ORDER_KEYS } from '../select'
import { Cron } from 'croner'

export * from './schedule'

export {
  factoryLineKey,
  readFactoryRecord,
  readFactoryStarts,
  recordFactorySkip,
  type FactorySkip,
  recordFactoryStart,
  type FactoryStart,
  type FactoryStartResult,
  type FactoryStepRange,
} from './start-record'

const RISKS = ['green', 'yellow', 'red'] as const

export type FactoryCriterion =
  | { readonly and: readonly FactoryCriterion[] }
  | { readonly or: readonly FactoryCriterion[] }
  | { readonly not: FactoryCriterion }
  | { readonly status: readonly string[] }
  | { readonly has: readonly string[] }
  | { readonly lacks: readonly string[] }
  | { readonly type: readonly string[] }
  | { readonly initiative: readonly string[] }
  | { readonly epic: readonly string[] }
  | { readonly root: readonly string[] }
  | { readonly assignee: readonly string[] }
  | { readonly risk: readonly (typeof RISKS)[number][] }
  | { readonly priority: readonly number[] }
  | { readonly 'closed-dependencies-only': true }

export interface FactorySelection {
  readonly criteria?: FactoryCriterion
  readonly exclusions?: FactoryCriterion
  readonly order?: readonly (typeof ORDER_KEYS)[number][]
  readonly maximum?: number
}

export type FactoryFleet = string | Readonly<Record<string, string>>

export interface FactoryLine extends FactorySelection {
  readonly workflow: string
  readonly configuration?: string
  readonly on: 'manual' | 'schedule'
  readonly cron?: string
  readonly timezone?: string
  readonly 'max-delay-minutes'?: number
  readonly limits?: {
    readonly 'duration-minutes'?: number
    readonly 'token-budget'?: number
    readonly parallel?: number
    readonly 'frequency-minutes'?: number
  }
  readonly fleet?: FactoryFleet
  readonly steps?: Readonly<Record<string, { readonly fleet?: FactoryFleet }>>
}

export interface Factory extends FactorySelection {
  readonly fleet?: FactoryFleet
  readonly lines: Readonly<Record<string, FactoryLine>>
}

type FactorySource = { readonly file: string; readonly lines: Lines }
type ParsedDefinition = {
  readonly factory: Factory
  readonly source: FactorySource
  readonly errors: readonly []
}
type InvalidFactory = { readonly factory?: undefined; readonly errors: readonly WorkflowError[] }
type ParsedFactory = ParsedDefinition | InvalidFactory

export interface ResolvedFactoryLine
  extends Pick<
    FactoryLine,
    'workflow' | 'configuration' | 'on' | 'limits' | 'cron' | 'timezone' | 'max-delay-minutes'
  > {
  readonly selection: FactorySelection
  readonly fleet: FactoryFleet | null
  readonly steps: Readonly<Record<string, { readonly fleet: FactoryFleet | null }>>
}

type ValidatedFactory =
  | (ParsedDefinition & { readonly lines: Readonly<Record<string, ResolvedFactoryLine>> })
  | InvalidFactory

const text: JsonSchema = { type: 'string', pattern: '\\S' }
const positive: JsonSchema = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
const textList: JsonSchema = { type: 'array', items: text }
const criterion: JsonSchema = {
  type: 'object',
  minProperties: 1,
  additionalProperties: false,
  properties: {
    and: { type: 'array', items: {} },
    or: { type: 'array', items: {} },
    not: { type: 'object' },
    status: { type: 'array', items: { enum: CARD_STATES } },
    has: textList,
    lacks: textList,
    type: textList,
    initiative: textList,
    epic: textList,
    root: textList,
    assignee: textList,
    risk: { type: 'array', items: { enum: RISKS } },
    priority: {
      type: 'array',
      items: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    },
    'closed-dependencies-only': { const: true },
  },
}
const selection = {
  criteria: { type: 'object' },
  exclusions: { type: 'object' },
  order: { type: 'array', items: { enum: ORDER_KEYS } },
  maximum: positive,
} satisfies Record<string, JsonSchema>
const fleet: JsonSchema = {
  anyOf: [
    text,
    {
      type: 'object',
      minProperties: 1,
      propertyNames: { pattern: '\\S' },
      additionalProperties: text,
    },
  ],
}
const factorySchema: JsonSchema = {
  type: 'object',
  required: ['lines'],
  additionalProperties: false,
  properties: {
    ...selection,
    fleet,
    lines: {
      type: 'object',
      minProperties: 1,
      propertyNames: { pattern: STEP_ID },
      additionalProperties: {
        type: 'object',
        required: ['workflow', 'on'],
        additionalProperties: false,
        properties: {
          ...selection,
          workflow: text,
          configuration: text,
          on: { enum: ['manual', 'schedule'] },
          cron: text,
          timezone: text,
          'max-delay-minutes': positive,
          fleet,
          limits: {
            type: 'object',
            minProperties: 1,
            additionalProperties: false,
            properties: {
              'duration-minutes': positive,
              'token-budget': positive,
              parallel: positive,
              'frequency-minutes': positive,
            },
          },
          steps: {
            type: 'object',
            additionalProperties: {
              type: 'object',
              additionalProperties: false,
              properties: { fleet },
            },
          },
        },
      },
    },
  },
}

function criterionErrors(value: unknown, source: FactorySource, path: Path): WorkflowError[] {
  const errors = violations(criterion, value, path).map(found => errorAt(source, found.path, found))
  if (errors.length > 0) return errors
  const members = Object.entries(value as Record<string, unknown>)
  if (members.length !== 1)
    return [
      errorAt(source, path, {
        problem: 'expected one criterion',
        fix: 'combine criteria with an and/or group',
      }),
    ]
  const [[operator, operand]] = members as [[string, unknown]]
  const at = [...path, operator]
  if (operator === 'not') return criterionErrors(operand, source, at)
  if (!Array.isArray(operand)) return []
  if (operand.length === 0)
    return [errorAt(source, at, { problem: 'is empty', fix: 'add at least one entry' })]
  return operator === 'and' || operator === 'or'
    ? operand.flatMap((child, index) => criterionErrors(child, source, [...at, index]))
    : []
}

function validateCron(
  cron: string,
  fail: (key: string, problem: string, fix: string) => unknown,
): void {
  if (cron.trim().split(/\s+/).length !== 5)
    fail('cron', 'cron must have five fields', 'use a five-field cron expression')
  else {
    try {
      if (new Cron(cron, { timezone: 'UTC' }).nextRun(new Date('2000-01-01T00:00:00Z')) === null)
        fail('cron', 'invalid cron expression', 'use a cron expression with a possible date')
    } catch {
      fail('cron', 'invalid cron expression', 'use a valid cron expression')
    }
  }
}

function scheduleErrors(line: FactoryLine, source: FactorySource, name: string): WorkflowError[] {
  const errors: WorkflowError[] = []
  const path = ['lines', name]
  const fail = (key: string, problem: string, fix: string) =>
    errors.push(errorAt(source, [...path, key], { problem, fix }))
  for (const key of ['cron', 'timezone', 'max-delay-minutes'] as const) {
    if (line[key] === undefined) continue
    if (line.on !== 'schedule')
      fail(key, 'schedule fields require on: schedule', 'remove the field or use on: schedule')
    else if (key !== 'cron' && line.cron === undefined)
      fail(key, 'requires cron', 'add a cron expression')
  }
  if (line.cron !== undefined) validateCron(line.cron, fail)
  if (line.timezone !== undefined) {
    try {
      if (/^[+-]/.test(line.timezone)) throw new Error('Offset is not an IANA timezone')
      new Intl.DateTimeFormat('en', { timeZone: line.timezone })
    } catch {
      fail('timezone', 'invalid timezone', 'use a valid IANA timezone')
    }
  }
  return errors
}

export function parseFactory(text: string, file: string): ParsedFactory {
  const parsed = parseStrict(text, file)
  if (parsed.lines === undefined) return { errors: parsed.errors }
  const source = { file, lines: parsed.lines }
  const shape = violations(factorySchema, parsed.value).map(found =>
    errorAt(source, found.path, found),
  )
  if (shape.length > 0) return { errors: shape }
  const factory = parsed.value as Factory
  const selections: [Path, FactorySelection][] = [
    [[], factory],
    ...Object.entries(factory.lines).map(([name, line]): [Path, FactorySelection] => [
      ['lines', name],
      line,
    ]),
  ]
  const errors = selections.flatMap(([path, selection]) =>
    (['criteria', 'exclusions'] as const).flatMap(key => {
      const value = selection[key]
      return value === undefined ? [] : criterionErrors(value, source, [...path, key])
    }),
  )
  for (const [name, line] of Object.entries(factory.lines))
    errors.push(...scheduleErrors(line, source, name))
  return errors.length > 0 ? { errors } : { factory, source, errors: [] }
}

interface FactoryReferences {
  workflow(name: string): {
    readonly workflow?: Workflow | undefined
    readonly errors: readonly WorkflowError[]
  }
  configuration(name: string):
    | {
        readonly configuration?: Configuration | undefined
        readonly errors: readonly WorkflowError[]
      }
    | undefined
}

function checkReference<T extends { readonly errors: readonly WorkflowError[] }>(
  ref: string | undefined,
  source: FactorySource,
  path: Path,
  locate: (name: string) => T | undefined,
): { readonly value?: T; readonly errors: readonly WorkflowError[] } {
  if (ref === undefined) return { errors: [] }
  const key = String(path[path.length - 1])
  const failure = (problem: string, fix: string) => errorAt(source, path, { problem, fix })
  try {
    const value = locate(ref)
    if (value !== undefined)
      return {
        value,
        errors: value.errors.map(error =>
          failure(formatError(error), `correct the referenced ${key}`),
        ),
      }
    return {
      errors: [failure(`unknown ${key} '${ref}'`, `use an existing ${key} name or file path`)],
    }
  } catch (error) {
    return {
      errors: [
        failure(
          error instanceof Error ? error.message : String(error),
          `check the ${key} name or file path`,
        ),
      ],
    }
  }
}

function combineExclusions(
  factory?: FactoryCriterion,
  line?: FactoryCriterion,
): FactoryCriterion | undefined {
  return factory && line ? { or: [factory, line] } : (line ?? factory)
}

function resolveSelection(factory: FactorySelection, line: FactorySelection): FactorySelection {
  const criteria = line.criteria ?? factory.criteria
  const exclusions = combineExclusions(factory.exclusions, line.exclusions)
  const order = line.order ?? factory.order
  const maximum = line.maximum ?? factory.maximum
  return {
    ...(criteria !== undefined && { criteria }),
    ...(exclusions !== undefined && { exclusions }),
    ...(order !== undefined && { order }),
    ...(maximum !== undefined && { maximum }),
  }
}

function resolveLine(
  factory: Factory,
  line: FactoryLine,
  workflow: Workflow,
  configured: ReturnType<FactoryReferences['configuration']>,
): ResolvedFactoryLine {
  const fleet = line.fleet ?? factory.fleet ?? null
  const { on, configuration, limits, cron, timezone } = line
  // As in `pair run`, the configuration replaces the workflow's filter or order when set.
  const select = { ...workflow.select, ...configured?.configuration?.select }
  return {
    workflow: line.workflow,
    on,
    ...(configuration !== undefined && { configuration }),
    ...(limits !== undefined && { limits }),
    ...(cron !== undefined && { cron }),
    ...(timezone !== undefined && { timezone }),
    ...(line['max-delay-minutes'] !== undefined && {
      'max-delay-minutes': line['max-delay-minutes'],
    }),
    selection: effectiveFactorySelection(resolveSelection(factory, line), select),
    fleet,
    steps: Object.fromEntries(
      addressedSteps(workflow).map(({ id }) => [id, { fleet: line.steps?.[id]?.fleet ?? fleet }]),
    ),
  }
}

export function validateFactory(
  text: string,
  file: string,
  refs: FactoryReferences,
): ValidatedFactory {
  const parsed = parseFactory(text, file)
  if (parsed.factory === undefined) return parsed
  const { factory, source } = parsed
  const errors: WorkflowError[] = []
  const lines = new Map<string, ResolvedFactoryLine>()
  for (const [name, line] of Object.entries(factory.lines)) {
    const path = ['lines', name]
    const checked = checkReference(line.workflow, source, [...path, 'workflow'], refs.workflow)
    errors.push(...checked.errors)
    const configured = checkReference(
      line.configuration,
      source,
      [...path, 'configuration'],
      refs.configuration,
    )
    errors.push(...configured.errors)
    const workflow = checked.value?.workflow
    if (workflow === undefined) continue
    const steps = new Set(addressedSteps(workflow).map(step => step.id))
    errors.push(
      ...Object.keys(line.steps ?? {})
        .filter(id => !steps.has(id))
        .map(id =>
          errorAt(source, [...path, 'steps', id], {
            problem: `unknown step '${id}' in workflow '${line.workflow}'`,
            fix: 'use a step ID from the referenced workflow',
          }),
        ),
    )
    lines.set(name, resolveLine(factory, line, workflow, configured.value))
  }
  return errors.length > 0 ? { errors } : { ...parsed, lines: Object.fromEntries(lines) }
}
