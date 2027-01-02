const FLEET_V1_PREFIX = 'pair.fleet.v1.'

const EVENT_NAMES = [
  'runner.hello',
  'runner.heartbeat',
  'runner.bye',
  'run.snapshot',
  'run.started',
  'run.ended',
  'step.started',
  'step.ended',
  'step.parked',
  'step.fault',
  'telemetry.row',
  'log.chunk',
] as const

type EventName = (typeof EVENT_NAMES)[number]

type FleetV1EventType = `${typeof FLEET_V1_PREFIX}${EventName}`
export const FLEET_V2_SNAPSHOT = 'pair.fleet.v2.run.snapshot'
export const FLEET_V2_PROGRESS = 'pair.fleet.v2.run.progress'
export const FLEET_V2_PARENT = 'pair.fleet.v2.run.parent'
export const FLEET_V2_RESYNC = 'pair.fleet.v2.runner.resync'
export type FleetEventType =
  | FleetV1EventType
  | typeof FLEET_V2_SNAPSHOT
  | typeof FLEET_V2_RESYNC
  | typeof FLEET_V2_PROGRESS
  | typeof FLEET_V2_PARENT
/** The published v1 event catalog. The negotiated v2 snapshot is available separately. */
export const FLEET_EVENT_TYPES: readonly FleetV1EventType[] = EVENT_NAMES.map<FleetV1EventType>(
  name => `${FLEET_V1_PREFIX}${name}`,
)

export interface FleetAcknowledgement {
  readonly ackedSeq: number
  readonly protocol?: number
}

export interface FleetEnvelope {
  readonly specversion: '1.0'
  readonly id: string
  readonly source: string
  readonly time: string
  readonly subject: string
  readonly pairseq: number
  readonly pairrunner: string
  readonly pairboot: string
  readonly pairrepo: string
  readonly pairrun: string
  readonly pairinstance: string
}

/** The shared wire shape includes types that a hub can acknowledge as discarded. */
export type FleetWireEvent = FleetEnvelope & { readonly type: string; readonly data: object }

export const RUN_END_STATES = ['done', 'failed', 'parked', 'skipped'] as const
export const RUN_STATES = ['running', 'done', 'failed', 'parked'] as const
export const STEP_END_STATES = [
  'ok',
  'failed',
  'blocked',
  'needs-decision',
  'skipped',
  'exhausted',
] as const
export const STEP_STATES = ['pending', 'running', ...STEP_END_STATES] as const
export const PARKED_STEP_STATES = ['blocked', 'needs-decision', 'exhausted'] as const
export const FAULT_KINDS = ['timeout', 'idle', 'crash', 'no-result', 'invalid-result'] as const
export const SUPERVISOR_ACTIONS = [
  'retry',
  'continue',
  'wait',
  'kill',
  'park',
  'ask-human',
] as const
export const ESCALATION_ACTIONS = ['stop', 'continue'] as const
export const EXECUTION_HOSTS = ['pair-run', 'session', 'claude-workflow'] as const

type RunEndState = (typeof RUN_END_STATES)[number]
type StepEndState = (typeof STEP_END_STATES)[number]

interface Execution {
  readonly step: string
  readonly kind: string
  readonly attempt: number
  readonly round?: number
}

interface RunSnapshot {
  readonly state: (typeof RUN_STATES)[number]
  readonly workflow: { readonly name: string; readonly hash: string }
  readonly configuration?: { readonly hash: string }
  readonly card?: string
  readonly steps: readonly {
    readonly step: string
    readonly state: (typeof STEP_STATES)[number]
    readonly executions?: number
    readonly round?: number
    /** Redact on the runner before sending. */
    readonly summary?: string
    /** Redact on the runner before sending. */
    readonly reason?: string
  }[]
  readonly loops?: readonly {
    readonly step: string
    readonly round: number
    readonly max: number
    readonly exhausted?: boolean
  }[]
}

interface SnapshotProgress {
  readonly done: number
  readonly total: number
  readonly loops: readonly {
    readonly step: string
    readonly round: number
    readonly max: number
  }[]
}

interface Diagnosis {
  readonly kind: (typeof FAULT_KINDS)[number]
  readonly exitCode: number | null
  readonly signal: string | null
  readonly elapsedMs: number
  readonly timeoutSeconds?: number
  /** Redact on the runner before sending. */
  readonly detail: string
  /** Redact each line on the runner before sending. */
  readonly stderrTail: readonly string[]
}

export type FleetTokenEntry =
  | { readonly source: 'measured' | 'estimated'; readonly value: number }
  | { readonly source: 'unknown'; readonly value: null }

type TokenName = 'read' | 'cached' | 'written'
type Tokens = Readonly<Record<TokenName, FleetTokenEntry>>
type TokenTotals = Readonly<
  Record<TokenName, FleetTokenEntry & { readonly unknown?: readonly string[] }>
>

interface LedgerRow {
  readonly schema: 2
  readonly durationMs: number
  readonly workflow: string
  readonly card?: string
}

/** Projected schema-2 ledger records. The event envelope carries the run identity. */
export type FleetTelemetryRow = LedgerRow &
  (
    | (Execution & {
        readonly type: 'step'
        readonly uses: string
        readonly host: (typeof EXECUTION_HOSTS)[number]
        readonly engine: string
        readonly model?: string
        readonly effort?: string
        readonly startedAt: string
        readonly status: StepEndState
        readonly tokens: Tokens
        readonly estimate?: 'lower-bound-from-text'
        readonly findingCounts?: {
          readonly open: number
          readonly blockingOpen?: number
          readonly resolved: number
          readonly new: number
        }
        readonly diagnosis?: Diagnosis
        readonly escalate?: {
          readonly status: Exclude<StepEndState, 'ok' | 'skipped'>
          readonly do: (typeof ESCALATION_ACTIONS)[number]
        }
        /** Redact on the runner before sending. */
        readonly reason?: string
      })
    | {
        readonly type: 'run'
        readonly status: RunEndState
        readonly tokens: TokenTotals
        readonly steps: number
        readonly historical?: true
      }
    | {
        readonly type: 'supervisor'
        readonly tokens: Tokens
        readonly directive?: { readonly do: (typeof SUPERVISOR_ACTIONS)[number] }
      }
    | { readonly type: 'reopen'; readonly durationMs: 0 }
  )

export const MAX_LOG_BYTES = 5_000_000
export const FLEET_LOG_UNAVAILABLE = ['no-transcript', 'engine-unsupported'] as const
export type FleetLogUnavailable = (typeof FLEET_LOG_UNAVAILABLE)[number]

interface EventData {
  readonly 'runner.hello': {
    readonly protocol: readonly number[]
    readonly cliVersion: string
    readonly engines: readonly string[]
    readonly repos: readonly string[]
    readonly slots: number
  }
  readonly 'runner.heartbeat': { readonly activeRuns: number }
  readonly 'runner.bye': {
    /** Redact on the runner before sending. */
    readonly reason?: string
  }
  readonly 'run.snapshot': RunSnapshot
  readonly 'run.started': { readonly workflow: string; readonly card?: string }
  readonly 'run.ended': {
    readonly status: RunEndState
    /** Redact on the runner before sending. */
    readonly summary?: string
    /** Redact on the runner before sending. */
    readonly reason?: string
  }
  readonly 'step.started': Execution
  readonly 'step.ended': Execution & {
    readonly state: StepEndState
    /** Redact on the runner before sending. */
    readonly summary?: string
    /** Redact on the runner before sending. */
    readonly reason?: string
  }
  readonly 'step.parked': Execution & {
    readonly state: (typeof PARKED_STEP_STATES)[number]
    readonly action?: (typeof ESCALATION_ACTIONS)[number]
    /** Redact on the runner before sending. */
    readonly reason?: string
  }
  readonly 'step.fault': Execution & { readonly fault: Diagnosis }
  readonly 'telemetry.row': FleetTelemetryRow
  readonly 'log.chunk': {
    readonly step: string
    readonly attempt: number
    readonly round?: number
    readonly offset: number
    readonly final: boolean
    readonly captureId?: string
    readonly requestId?: string
    readonly unavailable?: FleetLogUnavailable
    /** Redact on the runner before sending. */
    readonly text: string
  }
}

/** Runner lifecycle events carry empty run coordinates. */
type RunnerScope = { readonly [Key in 'pairrepo' | 'pairrun' | 'pairinstance']: '' }

type FleetEventByType = {
  [Name in EventName as `${typeof FLEET_V1_PREFIX}${Name}`]: FleetEnvelope & {
    readonly type: `${typeof FLEET_V1_PREFIX}${Name}`
    readonly data: EventData[Name]
  } & (Name extends `runner.${string}` ? RunnerScope : { readonly pairrepo: `${string}/${string}` })
} & {
  [FLEET_V2_RESYNC]: FleetEnvelope &
    RunnerScope & {
      readonly type: typeof FLEET_V2_RESYNC
      readonly data: Record<string, never>
    }
  [FLEET_V2_PROGRESS]: FleetEnvelope & {
    readonly type: typeof FLEET_V2_PROGRESS
    readonly pairrepo: `${string}/${string}`
    readonly data: SnapshotProgress
  }
  [FLEET_V2_PARENT]: FleetEnvelope & {
    readonly type: typeof FLEET_V2_PARENT
    readonly pairrepo: `${string}/${string}`
    readonly data: { readonly parentRun: string }
  }
  [FLEET_V2_SNAPSHOT]: FleetEnvelope & {
    readonly type: typeof FLEET_V2_SNAPSHOT
    readonly pairrepo: `${string}/${string}`
    readonly data: RunSnapshot & { readonly progress: SnapshotProgress }
  }
}

export type FleetEvent<Type extends FleetEventType = FleetEventType> = FleetEventByType[Type]

/** Hub-to-runner read request. File locations and session IDs are resolved locally. */
export interface FleetLogRequest {
  readonly type: 'log.request'
  readonly id: string
  readonly repo: `${string}/${string}`
  readonly runId: string
  readonly instanceId: string
  readonly step: string
  readonly attempt: number
  readonly round?: number
}
