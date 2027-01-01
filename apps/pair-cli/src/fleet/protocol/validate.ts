import {
  FLEET_ENVELOPE_SCHEMA,
  FLEET_LOG_REQUEST_SCHEMA,
  FLEET_EVENT_SCHEMAS,
  type FleetSchema,
} from './schemas'
import type { FleetEnvelope, FleetEvent, FleetEventType, FleetLogRequest } from './types'

export const MAX_BATCH_BYTES = 1_000_000
export const MAX_BATCH_EVENTS = 500

export interface InvalidFleetInput {
  readonly status: 'invalid'
  readonly field: string
  readonly message: string
  readonly type?: string
  readonly index?: number
}

interface EventMetadata {
  readonly type: string
  readonly pairrunner: string
  readonly pairseq: number
}

export type FleetEventValidation =
  | { readonly status: 'accepted'; readonly event: FleetEvent }
  | ({ readonly status: 'discarded' } & EventMetadata)
  | InvalidFleetInput

export type FleetBatchValidation =
  | {
      readonly status: 'accepted'
      readonly events: readonly FleetEvent[]
      readonly discardedByType: Readonly<Record<string, number>>
      readonly discardedSeqs: readonly number[]
    }
  | InvalidFleetInput

interface Problem {
  readonly field: string
  readonly reason: string
}

function invalid(field: string, reason: string, type?: string): InvalidFleetInput {
  return {
    status: 'invalid',
    field,
    message: `${type === undefined ? field : `${type} ${field}`} ${reason}`,
    ...(type !== undefined && { type }),
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const matchesType = {
  object: isRecord,
  array: Array.isArray,
  string: (value: unknown) => typeof value === 'string',
  integer: Number.isInteger,
  number: Number.isFinite,
  boolean: (value: unknown) => typeof value === 'boolean',
}

function matchesLiterals(schema: FleetSchema, value: unknown): boolean {
  if (schema.const !== undefined && value !== schema.const) return false
  return schema.enum === undefined || schema.enum.some(option => value === option)
}

const DATE_TIME =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(?:\.\d+)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

// IERS effective dates after each positive leap second, excluding the initial UTC offset.
// https://hpiers.obspm.fr/iers/bul/bulc/Leap_Second.dat
const UTC_MIDNIGHTS_AFTER_LEAP_SECONDS = new Set(
  [
    '1972-07-01',
    '1973-01-01',
    '1974-01-01',
    '1975-01-01',
    '1976-01-01',
    '1977-01-01',
    '1978-01-01',
    '1979-01-01',
    '1980-01-01',
    '1981-07-01',
    '1982-07-01',
    '1983-07-01',
    '1985-07-01',
    '1988-01-01',
    '1990-01-01',
    '1991-01-01',
    '1992-07-01',
    '1993-07-01',
    '1994-07-01',
    '1996-01-01',
    '1997-07-01',
    '1999-01-01',
    '2006-01-01',
    '2009-01-01',
    '2012-07-01',
    '2015-07-01',
    '2017-01-01',
  ].map(date => Date.parse(date)),
)

function isDateTime(value: string): boolean {
  const match = DATE_TIME.exec(value)
  if (match === null) return false
  const date = value.slice(0, 10)
  if (!new Date(date).toISOString().startsWith(date)) return false
  if (match[1] !== '60') return true

  // Use :59 with the original offset to locate the UTC boundary after :60.
  const previousSecond = Date.parse(`${value.slice(0, 17)}59${match[2]}`)
  return UTC_MIDNIGHTS_AFTER_LEAP_SECONDS.has(previousSecond + 1000)
}

function stringProblem(schema: FleetSchema, value: string, field: string): Problem | undefined {
  if (schema.minLength !== undefined && Array.from(value).length < schema.minLength) {
    return { field, reason: `must contain at least ${schema.minLength} characters` }
  }
  if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
    return { field, reason: 'does not match the required pattern' }
  }
  if (schema.format === 'date-time' && !isDateTime(value)) {
    return { field, reason: 'must be an RFC 3339 date-time' }
  }
  return undefined
}

function numberProblem(schema: FleetSchema, value: number, field: string): Problem | undefined {
  if (schema.minimum !== undefined && value < schema.minimum) {
    return { field, reason: `must be at least ${schema.minimum}` }
  }
  if (schema.maximum !== undefined && value > schema.maximum) {
    return { field, reason: `must be at most ${schema.maximum}` }
  }
  return undefined
}

const childField = (field: string, key: PropertyKey): string =>
  field === '' ? String(key) : `${field}.${String(key)}`

function objectProblem(
  schema: FleetSchema,
  value: Record<string, unknown>,
  field: string,
): Problem | undefined {
  const missing = schema.required?.find(key => !Object.hasOwn(value, key))
  if (missing !== undefined) return { field: childField(field, missing), reason: 'is required' }

  const properties = schema.properties ?? {}
  for (const key of Reflect.ownKeys(value)) {
    const path = childField(field, key)
    if (typeof key === 'string' && Object.hasOwn(properties, key)) {
      const property = properties[key]!
      // An empty schema leaves the payload opaque, including on the shared envelope.
      if (Object.keys(property).length === 0) continue
      const problem = schemaProblem(property, value[key], path)
      if (problem !== undefined) return problem
    } else if (schema.additionalProperties === false) {
      return { field: path, reason: 'is not allowed' }
    }
  }
  return undefined
}

function arrayProblem(
  schema: FleetSchema,
  value: readonly unknown[],
  field: string,
): Problem | undefined {
  if (schema.minItems !== undefined && value.length < schema.minItems) {
    return { field, reason: `must contain at least ${schema.minItems} items` }
  }
  if (schema.items === undefined) return undefined
  for (const [index, item] of value.entries()) {
    const path = childField(field, index)
    if (!Object.hasOwn(value, index)) return { field: path, reason: 'is required' }
    const problem = schemaProblem(schema.items, item, path)
    if (problem !== undefined) return problem
  }
  return undefined
}

function unionProblem(
  choices: readonly FleetSchema[],
  value: unknown,
  field: string,
): Problem | undefined {
  const problems = choices.map(choice => schemaProblem(choice, value, field))
  if (problems.includes(undefined)) return undefined

  const tagged = taggedUnionChoice(choices, value)
  if (tagged !== undefined) {
    return (
      problems[tagged.index] ?? {
        field: childField(field, tagged.tag),
        reason: 'must match an allowed value',
      }
    )
  }
  return { field, reason: 'must match one of the allowed shapes' }
}

/** Telemetry rows and token entries select their shape with a literal property. */
export function taggedUnionChoice(choices: readonly FleetSchema[], value: unknown) {
  if (!isRecord(value)) return undefined
  const tag = ['type', 'source'].find(key =>
    choices.every(choice => {
      const rule = choice.properties?.[key]
      return rule?.const !== undefined || rule?.enum !== undefined
    }),
  )
  if (tag === undefined) return undefined
  const index = choices.findIndex(
    choice => Object.hasOwn(value, tag) && matchesLiterals(choice.properties![tag]!, value[tag]),
  )
  return { tag, index }
}

function schemaProblem(schema: FleetSchema, value: unknown, field: string): Problem | undefined {
  if (schema.type !== undefined && !matchesType[schema.type](value)) {
    return { field: field || 'event', reason: `must be of type ${schema.type}` }
  }
  if (!matchesLiterals(schema, value)) return { field, reason: 'must match an allowed value' }
  if (schema.anyOf !== undefined) return unionProblem(schema.anyOf, value, field)
  if (schema.type === 'object')
    return objectProblem(schema, value as Record<string, unknown>, field)
  if (schema.type === 'array') return arrayProblem(schema, value as readonly unknown[], field)
  if (typeof value === 'string') return stringProblem(schema, value, field)
  if (typeof value === 'number') return numberProblem(schema, value, field)
  return undefined
}

function eventType(value: unknown): string | undefined {
  const type = isRecord(value) && Object.hasOwn(value, 'type') ? value['type'] : undefined
  return typeof type === 'string' ? type : undefined
}

export function fleetEventSchema(type: unknown): FleetSchema | undefined {
  return typeof type === 'string' && Object.hasOwn(FLEET_EVENT_SCHEMAS, type)
    ? FLEET_EVENT_SCHEMAS[type as FleetEventType]
    : undefined
}

export function matchesFleetSchema(schema: FleetSchema, value: unknown): boolean {
  return schemaProblem(schema, value, '') === undefined
}

export function matchesFleetSource(source: unknown, runner: unknown): boolean {
  return typeof runner === 'string' && source === `pair-runner/${runner}`
}

export function validateLogRequest(value: unknown): FleetLogRequest | undefined {
  return matchesFleetSchema(FLEET_LOG_REQUEST_SCHEMA, value)
    ? (value as FleetLogRequest)
    : undefined
}

export function validateEvent(value: unknown): FleetEventValidation {
  const type = eventType(value)
  const schema = fleetEventSchema(type)
  const problem = schemaProblem(schema ?? FLEET_ENVELOPE_SCHEMA, value, '')
  if (problem !== undefined) return invalid(problem.field, problem.reason, type)

  const envelope = value as FleetEnvelope & EventMetadata
  const { source, pairrunner, pairseq } = envelope
  if (!matchesFleetSource(source, pairrunner))
    return invalid('source', 'must equal pair-runner/<pairrunner>', type)
  if (schema === undefined) return { status: 'discarded', type: envelope.type, pairrunner, pairseq }
  return { status: 'accepted', event: value as FleetEvent }
}

function sequenceProblem(
  event: EventMetadata,
  previous?: EventMetadata,
): InvalidFleetInput | undefined {
  if (previous === undefined) return undefined
  if (event.pairrunner !== previous.pairrunner) {
    return invalid('pairrunner', 'must identify the same runner throughout the batch', event.type)
  }
  if (event.pairseq <= previous.pairseq) {
    return invalid('pairseq', 'must increase throughout the batch', event.type)
  }
  return undefined
}

function validateEvents(values: readonly unknown[]): FleetBatchValidation {
  const events: FleetEvent[] = []
  const discardedByType: Record<string, number> = {}
  const discardedSeqs: number[] = []
  let previous: EventMetadata | undefined
  for (const [index, value] of values.entries()) {
    const result = validateEvent(value)
    if (result.status === 'invalid') return { ...result, index }
    const metadata = result.status === 'accepted' ? result.event : result
    const problem = sequenceProblem(metadata, previous)
    if (problem !== undefined) return { ...problem, index }
    previous = metadata
    if (result.status === 'accepted') {
      events.push(result.event)
    } else {
      discardedByType[result.type] = (discardedByType[result.type] ?? 0) + 1
      discardedSeqs.push(result.pairseq)
    }
  }
  return { status: 'accepted', events, discardedByType, discardedSeqs }
}

export function validateBatch(body: string): FleetBatchValidation {
  if (Buffer.byteLength(body, 'utf8') > MAX_BATCH_BYTES) {
    return invalid('batch', `must contain at most ${MAX_BATCH_BYTES} UTF-8 bytes`)
  }
  let values: unknown
  try {
    values = JSON.parse(body)
  } catch {
    return invalid('batch', 'must contain valid JSON')
  }
  if (!Array.isArray(values)) return invalid('batch', 'must be an array')
  if (values.length > MAX_BATCH_EVENTS) {
    return invalid('batch', `must contain at most ${MAX_BATCH_EVENTS} events`)
  }
  return validateEvents(values)
}
