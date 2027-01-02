import {
  ESCALATION_ACTIONS,
  EXECUTION_HOSTS,
  FAULT_KINDS,
  FLEET_EVENT_TYPES,
  FLEET_LOG_UNAVAILABLE,
  FLEET_V2_PROGRESS,
  FLEET_V2_PARENT,
  FLEET_V2_RESYNC,
  FLEET_V2_SNAPSHOT,
  PARKED_STEP_STATES,
  RUN_END_STATES,
  RUN_STATES,
  STEP_END_STATES,
  STEP_STATES,
  SUPERVISOR_ACTIONS,
  type FleetEventType,
} from './types'

/** Runner-only metadata omitted when the schema is serialized as JSON. */
export const FLEET_FREE_TEXT = Symbol('fleet-free-text')

/** JSON Schema 2020-12 keywords used by the Fleet contract. */
export interface FleetSchema {
  readonly [FLEET_FREE_TEXT]?: true
  readonly type?: 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean'
  readonly description?: string
  readonly const?: string | number | boolean | null
  readonly enum?: readonly (string | number | boolean | null)[]
  readonly properties?: Readonly<Record<string, FleetSchema>>
  readonly required?: readonly string[]
  readonly additionalProperties?: false
  readonly items?: FleetSchema
  readonly anyOf?: readonly FleetSchema[]
  readonly pattern?: string
  readonly minLength?: number
  readonly minItems?: number
  readonly minimum?: number
  readonly maximum?: number
  readonly format?: 'date-time'
}

interface FleetEventSchema extends FleetSchema {
  readonly $schema: 'https://json-schema.org/draft/2020-12/schema'
}

function closedObject(
  required: Readonly<Record<string, FleetSchema>>,
  optional?: Readonly<Record<string, FleetSchema>>,
): FleetSchema {
  return {
    type: 'object',
    properties: { ...required, ...optional },
    required: Object.keys(required),
    additionalProperties: false,
  }
}

const string = { type: 'string' } as const
const identifier = { ...string, minLength: 1 }
const flag = { type: 'boolean' } as const
const timestamp = { ...string, format: 'date-time' } as const
const integer = { type: 'integer', maximum: Number.MAX_SAFE_INTEGER } as const
const count = { ...integer, minimum: 0 }
const positive = { ...count, minimum: 1 }
const duration = { type: 'number', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const
const empty = { const: '' }
export const FLEET_REPO_PATTERN = '^(?!\\.{1,2}/)[A-Za-z0-9._-]+/(?!\\.{1,2}$)[A-Za-z0-9._-]+$'
const repo = {
  ...string,
  pattern: FLEET_REPO_PATTERN,
  description: 'Normalized Git remote owner/name.',
}
const text: FleetSchema = {
  ...string,
  [FLEET_FREE_TEXT]: true,
  description: 'Free text. Redact on the runner before sending.',
}
const nullable = (schema: FleetSchema): FleetSchema => ({ anyOf: [schema, { const: null }] })
const list = (items: FleetSchema): FleetSchema => ({ type: 'array', items })

export const FLEET_LOG_REQUEST_SCHEMA = closedObject(
  {
    type: { const: 'log.request' },
    id: identifier,
    repo,
    runId: identifier,
    instanceId: identifier,
    step: identifier,
    attempt: positive,
  },
  { round: count },
)

const runScope = { pairrepo: repo, pairrun: identifier, pairinstance: identifier }
const runnerScope = { pairrepo: empty, pairrun: empty, pairinstance: empty }
const envelope = {
  specversion: { const: '1.0' },
  id: { ...identifier, description: 'Event ID assigned on outbox append. Replay preserves it.' },
  source: {
    ...string,
    pattern: '^pair-runner/[A-Za-z0-9._-]+$',
    description: 'Stable producer URI reference: pair-runner/<runnerId>.',
  },
  type: { ...string, pattern: '^pair\\.fleet\\.v[1-9][0-9]*\\..+$' },
  time: timestamp,
  subject: identifier,
  pairseq: count,
  pairrunner: identifier,
  pairboot: identifier,
  pairrepo: { anyOf: [repo, empty] },
  pairrun: string,
  pairinstance: string,
  data: {},
}

/** Shared envelope rules for sequence and type discovery. Payload checks use the per-event schemas. */
export const FLEET_ENVELOPE_SCHEMA = closedObject(envelope)

const execution = { step: identifier, kind: identifier, attempt: positive }
const executionOptions = { round: count }
const diagnosis = closedObject(
  {
    kind: { enum: FAULT_KINDS },
    exitCode: nullable(integer),
    signal: nullable(identifier),
    elapsedMs: duration,
    stderrTail: list(text),
    detail: text,
  },
  { timeoutSeconds: duration },
)
const findingCounts = closedObject(
  { open: count, resolved: count, new: count },
  { blockingOpen: count },
)

function tokenEntry(optional?: Readonly<Record<string, FleetSchema>>): FleetSchema {
  return {
    anyOf: [
      closedObject({ source: { enum: ['measured', 'estimated'] }, value: count }, optional),
      closedObject({ source: { const: 'unknown' }, value: { const: null } }, optional),
    ],
  }
}

function tokens(entry: FleetSchema): FleetSchema {
  return closedObject({ read: entry, cached: entry, written: entry })
}

const ledger = { schema: { const: 2 }, workflow: identifier, durationMs: duration }
const ledgerOptions = { card: identifier }
const telemetry: FleetSchema = {
  anyOf: [
    closedObject(
      {
        ...ledger,
        ...execution,
        type: { const: 'step' },
        uses: string,
        host: { enum: EXECUTION_HOSTS },
        engine: identifier,
        startedAt: timestamp,
        status: { enum: STEP_END_STATES },
        tokens: tokens(tokenEntry()),
      },
      {
        ...ledgerOptions,
        ...executionOptions,
        model: identifier,
        effort: identifier,
        estimate: { const: 'lower-bound-from-text' },
        findingCounts,
        diagnosis,
        escalate: closedObject({
          status: { enum: ['failed', ...PARKED_STEP_STATES] },
          do: { enum: ESCALATION_ACTIONS },
        }),
        reason: text,
      },
    ),
    closedObject(
      {
        ...ledger,
        type: { const: 'run' },
        status: { enum: RUN_END_STATES },
        tokens: tokens(tokenEntry({ unknown: list(identifier) })),
        steps: count,
      },
      { ...ledgerOptions, historical: { const: true } },
    ),
    closedObject(
      { ...ledger, type: { const: 'supervisor' }, tokens: tokens(tokenEntry()) },
      { ...ledgerOptions, directive: closedObject({ do: { enum: SUPERVISOR_ACTIONS } }) },
    ),
    closedObject({ ...ledger, type: { const: 'reopen' }, durationMs: { const: 0 } }, ledgerOptions),
  ],
}

const snapshot = {
  state: { enum: RUN_STATES },
  workflow: closedObject({ name: identifier, hash: identifier }),
  steps: list(
    closedObject(
      { step: identifier, state: { enum: STEP_STATES } },
      { executions: count, round: count, summary: text, reason: text },
    ),
  ),
}
const loopProgress = { step: identifier, round: count, max: positive }
const snapshotOptions = {
  card: identifier,
  configuration: closedObject({ hash: identifier }),
  loops: list(closedObject(loopProgress, { exhausted: flag })),
}

const progress = closedObject({
  done: count,
  total: count,
  loops: list(closedObject(loopProgress)),
})

const payloads: Readonly<Record<FleetEventType, FleetSchema>> = {
  'pair.fleet.v1.runner.hello': closedObject({
    protocol: { ...list(positive), minItems: 1 },
    cliVersion: identifier,
    engines: list(identifier),
    repos: list(repo),
    slots: count,
  }),
  'pair.fleet.v1.runner.heartbeat': closedObject({ activeRuns: count }),
  'pair.fleet.v1.runner.bye': closedObject({}, { reason: text }),
  'pair.fleet.v1.run.snapshot': closedObject(snapshot, snapshotOptions),
  [FLEET_V2_RESYNC]: closedObject({}),
  [FLEET_V2_SNAPSHOT]: closedObject({ ...snapshot, progress }, snapshotOptions),
  [FLEET_V2_PROGRESS]: progress,
  [FLEET_V2_PARENT]: closedObject({ parentRun: identifier }),
  'pair.fleet.v1.run.started': closedObject({ workflow: identifier }, { card: identifier }),
  'pair.fleet.v1.run.ended': closedObject(
    { status: { enum: RUN_END_STATES } },
    { summary: text, reason: text },
  ),
  'pair.fleet.v1.step.started': closedObject(execution, executionOptions),
  'pair.fleet.v1.step.ended': closedObject(
    { ...execution, state: { enum: STEP_END_STATES } },
    { ...executionOptions, summary: text, reason: text },
  ),
  'pair.fleet.v1.step.parked': closedObject(
    { ...execution, state: { enum: PARKED_STEP_STATES } },
    { ...executionOptions, action: { enum: ESCALATION_ACTIONS }, reason: text },
  ),
  'pair.fleet.v1.step.fault': closedObject({ ...execution, fault: diagnosis }, executionOptions),
  'pair.fleet.v1.telemetry.row': telemetry,
  'pair.fleet.v1.log.chunk': closedObject(
    {
      step: identifier,
      attempt: positive,
      offset: { ...count, description: 'Byte offset in the redacted UTF-8 log stream.' },
      final: flag,
      text,
    },
    {
      ...executionOptions,
      captureId: identifier,
      requestId: identifier,
      unavailable: { enum: FLEET_LOG_UNAVAILABLE },
    },
  ),
}

/** Standalone JSON Schema, with a closed envelope and payload, per event type. */
export const FLEET_EVENT_SCHEMAS = Object.fromEntries(
  (
    [
      ...FLEET_EVENT_TYPES,
      FLEET_V2_SNAPSHOT,
      FLEET_V2_RESYNC,
      FLEET_V2_PROGRESS,
      FLEET_V2_PARENT,
    ] as const
  ).map(type => [
    type,
    {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      ...closedObject({
        ...envelope,
        ...(type === FLEET_V2_RESYNC || type.startsWith('pair.fleet.v1.runner.')
          ? runnerScope
          : runScope),
        type: { const: type },
        data: payloads[type],
      }),
    },
  ]),
) as Readonly<Record<FleetEventType, FleetEventSchema>>
