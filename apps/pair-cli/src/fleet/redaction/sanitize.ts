import { Buffer } from 'node:buffer'
import { FLEET_FREE_TEXT, type FleetSchema } from '../protocol/schemas'
import type { FleetEvent, FleetEventType } from '../protocol/types'
import {
  fleetEventSchema,
  isRecord,
  matchesFleetSchema,
  matchesFleetSource,
  taggedUnionChoice,
} from '../protocol/validate'
import type { ProjectPattern } from './project-patterns'
import { createRedactor } from './redact'

type OutboxIdentity = 'id' | 'pairseq'

export type SanitizedFleetEvent = {
  [Type in FleetEventType]: Omit<FleetEvent<Type>, OutboxIdentity> &
    Partial<Pick<FleetEvent<Type>, OutboxIdentity>>
}[FleetEventType]

type Sanitization =
  | { readonly status: 'accepted'; readonly event: SanitizedFleetEvent }
  | { readonly status: 'discarded'; readonly discarded: 1 }

type RedactText = (text: string | Uint8Array) => string

function projectUnion(choices: readonly FleetSchema[], value: unknown, redactText: RedactText) {
  const tagged = taggedUnionChoice(choices, value)
  if (tagged !== undefined) {
    const choice = choices[tagged.index]
    return choice === undefined ? undefined : project(choice, value, redactText)
  }

  for (const choice of choices) {
    const projected = project(choice, value, redactText)
    if (matchesFleetSchema(choice, projected)) return projected
  }
  return undefined
}

function redactLines(lines: readonly unknown[], redactText: RedactText): string[] | undefined {
  const textLines: string[] = []
  for (const line of lines) {
    if (typeof line === 'string') textLines.push(line)
    else if (line instanceof Uint8Array) textLines.push(Buffer.from(line).toString('utf8'))
    else return undefined
  }
  if (textLines.length === 0) return textLines

  const joined = textLines.join('\n')
  const redacted = redactText(joined)
  return redacted === joined ? textLines : redacted.split('\n')
}

function projectArray(schema: FleetSchema, value: readonly unknown[], redactText: RedactText) {
  const items = schema.items
  if (items === undefined) return undefined

  const projected: unknown[] = []
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) return undefined
    projected.push(items[FLEET_FREE_TEXT] ? value[index] : project(items, value[index], redactText))
  }
  // A credential can span multiple stderr lines.
  return items[FLEET_FREE_TEXT] ? redactLines(projected, redactText) : projected
}

function projectScalar(schema: FleetSchema, value: unknown, redactText: RedactText): unknown {
  if (schema[FLEET_FREE_TEXT] && (typeof value === 'string' || value instanceof Uint8Array)) {
    return redactText(value)
  }
  return value === null || ['string', 'number', 'boolean'].includes(typeof value)
    ? value
    : undefined
}

function project(schema: FleetSchema, value: unknown, redactText: RedactText): unknown {
  if (schema.anyOf !== undefined) return projectUnion(schema.anyOf, value, redactText)
  if (schema.type === 'object' && isRecord(value)) {
    return Object.fromEntries(
      Object.entries(schema.properties ?? {})
        .filter(([key]) => Object.hasOwn(value, key))
        .map(([key, property]) => [key, project(property, value[key], redactText)]),
    )
  }
  if (schema.type === 'array' && Array.isArray(value))
    return projectArray(schema, value, redactText)
  return projectScalar(schema, value, redactText)
}

function isSanitizedEvent(schema: FleetSchema, value: unknown): value is SanitizedFleetEvent {
  const candidateSchema = {
    ...schema,
    required: schema.required?.filter(key => key !== 'id' && key !== 'pairseq') ?? [],
  }
  return (
    isRecord(value) &&
    matchesFleetSchema(candidateSchema, value) &&
    matchesFleetSource(value['source'], value['pairrunner'])
  )
}

function textRedactor(
  type: unknown,
  projectPatterns: readonly ProjectPattern[],
  redactedLogText: boolean,
): RedactText {
  const redact = createRedactor(projectPatterns)
  // Transcript captures are redacted in context before they are split into events.
  return redactedLogText && type === 'pair.fleet.v1.log.chunk'
    ? text => (typeof text === 'string' ? text : redact(text))
    : redact
}

export function sanitize(
  event: unknown,
  projectPatterns: readonly ProjectPattern[] = [],
  { redactedLogText = false }: { redactedLogText?: boolean } = {},
): Sanitization {
  try {
    const schema =
      isRecord(event) && Object.hasOwn(event, 'type') && fleetEventSchema(event['type'])
    if (schema) {
      const redactText = textRedactor(event['type'], projectPatterns, redactedLogText)
      const projected = project(schema, event, redactText)
      if (isSanitizedEvent(schema, projected)) return { status: 'accepted', event: projected }
    }
  } catch {
    // The error and input may contain credentials.
  }
  return { status: 'discarded', discarded: 1 }
}
