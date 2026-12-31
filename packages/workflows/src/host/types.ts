import type { RetryBackoff } from '../engine'
import { type InvocationStyle } from '../dispatch'
import {
  type EngineOutcome,
  type LimitReason,
  type RunDirectory,
  type RunEndStatus,
  type RunFiles,
  type RunHost,
  type StepLaunch,
  type StepExecutionIdentity,
  type TrackedCard,
} from '../engine'
import { type ResultFacts } from '../engine/confirm'
import { type Assignment, type CardState, type KindName } from '../grammar'
import {
  type Diagnosis,
  type FaultAttempt,
  type ProcessDiagnostics,
  type StepFaults,
} from '../diagnosis'
import type { CardFacts, Filter } from '../select'
import type { ScriptRun } from './script'
import { type StepResult, type StepStatus } from '../kinds'
import { type TelemetryHost, type Usage } from '../telemetry'

/** One line of a run: a step that starts, or a step that ended with its result. */
export interface StepEvent {
  readonly step: string
  readonly kind: KindName
  readonly state: 'running' | 'skipped' | StepStatus
  readonly summary?: string
  readonly reason?: string
  readonly detail?: string
}

export type AgentLaunchResult = (
  | { readonly final: string; readonly process?: ProcessDiagnostics }
  | { readonly fault: Diagnosis }
  | { readonly sessionMissing: true }
) & {
  readonly model?: string | undefined
  readonly sessionId?: string | undefined
  readonly settings?: StepSettings
}

/**
 * What a host implements. The package decides what runs next and what its result means; the host
 * owns everything the package must not touch: processes, the worktree, the console.
 */
export interface WorkflowHost {
  readonly waitForQuota?: RunDirectory['waitForQuota']
  readonly limit?: RunDirectory['limit']
  readonly supervise?: RunDirectory['supervise']
  readonly emit?: RunDirectory['emit']
  readonly takeProactive?: RunDirectory['takeProactive']
  /** The host that executes steps, when the caller identifies it. */
  readonly id?: RunHost
  /** #918: waits between attempts after a transient error. Absent: retries are immediate. */
  backoff?: RetryBackoff
  /** Told when a step starts waiting for a new attempt. */
  reportWaiting?(stepId: string, wait: { attempt: number; at: string }): void
  /** The disk, for the run directory. */
  readonly files: RunFiles
  readonly telemetryRoot?: string
  /** How the host's engine is told to run a skill. */
  readonly style: InvocationStyle
  /** A step whose engine is not the host's own: how that engine is told to run a skill. */
  readonly styleOf?: (stepId: string) => InvocationStyle
  /** Effective engine when this host can resume it. */
  readonly resumeEngineOf?: (stepId: string) => string | undefined
  readonly reportContextFallback?: (stepId: string, reason: string) => void
  /** Installed skill name for this step. */
  readonly skillOf?: (step: StepLaunch) => string
  /** The host's prompt-safety check. */
  readonly isSafeText: (value: string) => boolean
  /** How a headless host parks a step that needs the session conversation. */
  readonly parkInteractive?: StepResult & { readonly status: 'needs-decision' }
  /**
   * Launches an agent in the run's worktree and resolves to its final message or a process fault.
   * Rejects when the run is interrupted: nothing is
   * recorded, the step stays `running` on disk and runs again at the next launch. A host whose engine
   * reports usage hands it to `meter`; the last call is the step's usage.
   */
  launch(
    step: StepLaunch,
    message: string,
    meter: (usage: Usage) => void,
    resumeSessionId?: string,
  ): Promise<AgentLaunchResult>
  /** The card as it is now: what a step's `when` reads. Absent: a `when` on card facts matches. */
  card?(filter: Filter): Promise<CardFacts>
  /** Reads the card at each step boundary, to record its eligibility. Absent: no check. */
  readonly eligibility?: {
    read(card: string): Promise<TrackedCard>
    /** Recorded with an ineligible outcome. */
    readonly worktree?: string
  }
  /** Applies the step's directive before it starts. Returns a reason when the card is held. */
  assignCard?(assignment: Assignment): Promise<string | undefined>
  /** Upsert an escalation comment using its stable marker on the card. */
  commentOnCard?(comment: { card: string; marker: string; body: string }): Promise<void>
  /** Reports a failed escalation comment. */
  warn?(message: string): void
  /** Schedule isolated child runs for a fan-out step. */
  fanout?(step: StepLaunch, run: RunDirectory): Promise<StepResult>
  /** Runs a step of a host kind (`gate`, `approval`, `merge`): the result it returns, no agent. */
  perform?(step: StepLaunch): Promise<unknown>
  /** Runs the `script` of a step with `stdin` in the card worktree. */
  runScript?(step: StepLaunch, stdin: string): Promise<ScriptRun>
  /** Runs the `gates` of a step that ended `ok`: `undefined` when all pass, else the failed result. */
  runGates?(entries: readonly string[], step: StepLaunch): Promise<StepResult | undefined>
  /** The result's observable platform facts. */
  readResultFacts?(step: StepLaunch, result: StepResult): Promise<ResultFacts>
  readPrRiskFloor?(pr: number): Promise<string | undefined>
  riskTagFamily?(): string | null | undefined
  /** Whether the observed board status has already reached the target macrostate. */
  isAtLeastBoardStatus?(status: string | null, target: CardState): boolean
  /** Confirms the board transition before success becomes durable. */
  confirmState?(target: CardState): Promise<void>
  /** Sees step starts, results and condition failures in order. */
  report?(event: StepEvent): void
  /** Applies board transitions. Without assignCard, the implementation skill handles its start state. */
  transition?(event: StepEvent): Promise<void>
}

/** The settings a step launches with. */
export interface StepSettings {
  readonly engine: string
  readonly model?: string | undefined
  readonly effort?: string | undefined
}

/** Telemetry of a run, when it is on: absent, nothing is written and nothing else changes. */
export interface TelemetryOptions {
  readonly host: TelemetryHost
  /** What a step launches with: the configuration's resolution of its id. */
  readonly settings: (stepId: string) => StepSettings
  /** The clock. */
  readonly now?: () => Date
  /** Told once when a record cannot be written. */
  readonly warn?: (message: string) => void
  /** Tie retained step usage to its factory start in the same ledger write. */
  readonly factorySpendId?: string | undefined
  /** Save the factory's card list after metered progress. */
  readonly checkpointSpend?: (() => Promise<void>) | undefined
}

export interface RunOutcome {
  readonly run: RunEndStatus
  readonly limit?: LimitReason
  /** The last step result or condition failure from this launch. */
  readonly last?: StepEvent
  readonly faults?: readonly StepFaults[]
}

/** What a step exchanged with its agent: the two texts, and the usage when the host measured it. */
export interface Exchange {
  step: StepLaunch
  origin?: FaultAttempt['origin']
  sent: string
  final: string
  usage?: Usage | undefined
  unknownUsage?: boolean
  diagnosis?: Diagnosis
  /** The validation detail of the rejected result, for the retry prompt. */
  feedback?: string
  model?: string | undefined
  identity?: StepExecutionIdentity
}

export type TimedExchange = Omit<Exchange, 'step'> & { startedAt: Date }
export type OnRetry = (result: StepResult) => Promise<void>

export type Confirmation = { result: StepResult; invalidatePendingSuccess?: boolean }

export type RecordResult = Confirmation & {
  output?: string | undefined
  execution?: StepExecutionIdentity
  handoff?: string | undefined
}

export type StepExecutionResult =
  | StepResult
  | { status: 'skipped'; summary: string; reason: 'card-held'; detail?: string }

export type AgentReply =
  | { result: StepResult; final: string }
  | { fault: Diagnosis; invalid?: { result: StepResult; final: string } }

export interface AgentContext {
  sessionId?: string
  fallback?: string
}

export interface ObservedRun extends RunDirectory {
  readonly outcomes: EngineOutcome[]
}
