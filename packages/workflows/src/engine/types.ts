import { type FaultAttempt } from '../diagnosis'
import type { WhenDecision } from './decision'
import type { Eligibility, TrackedCard } from './eligibility'
import type { LimitReason } from './limits'
import {
  type CardState,
  type ContextMode,
  type EscalationRule,
  type KindName,
  type PromptPosition,
  type ResolvedAssignment,
  type Script,
  type Step,
  type Workflow,
} from '../grammar'
import { type StepResult, type StepStatus } from '../kinds'
import type { JsonSchema } from '../schema'
import { type CardFacts, type Filter } from '../select'
import type { WatchEvent } from './watch'

/**
 * The disk, as the engine needs it: the run directory and nothing else. A structural subset of the
 * host's file-system service, so the package imports no `fs` and a test passes an in-memory one.
 */
export interface RunFiles {
  existsSync(path: string): boolean
  readFileSync(path: string): string
  readdirSync?(path: string): readonly { name: string; isFile(): boolean }[]
  writeFile(path: string, content: string): Promise<void>
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>
  rename(from: string, to: string): Promise<void>
  statSync?(path: string): { mode: number }
  realpathSync?(path: string): string
  chmod?(path: string, mode: number): Promise<void>
  unlink?(path: string): Promise<void>
}

/** One run: `.pair/working/runs/<run-id>/` of the main checkout. */
export interface RunDirectory {
  readonly files: RunFiles
  readonly dir: string
  /** Shared by every card in the host's run, including fan-out children. */
  readonly waitForQuota?: () => Promise<void>
  /** Shared by all cards in this invocation. Never part of the saved workflow. */
  readonly limit?: () => LimitReason | undefined
  /** A validated plan the host already holds: scheduling uses it instead of reading the frozen copy. */
  readonly plan?: Workflow
  /** Standalone ledger directory resolved by the host. */
  readonly telemetryRoot?: string
  /** Factory start responsible for usage in this invocation. */
  readonly factorySpendId?: string | undefined
  /** Observes explicit escalation and loop exhaustion after the engine saves the outcome. */
  readonly observeOutcome?: (outcome: EngineOutcome) => void
  readonly evaluateUntil?: UntilEvaluator
  readonly supervise?: (event: SupervisorEvent) => Promise<unknown>
  /** Observes step lifecycle for a watching supervisor. */
  readonly emit?: (event: WatchEvent) => void
  /** Watch mode: a directive the watcher sent without a block, applied at the next step outcome. */
  readonly takeProactive?: () => Promise<unknown>
}

export interface SupervisorEvent {
  readonly event: string
  readonly run: {
    readonly id: string
    readonly workflow: string
    readonly card: string
    readonly step: string
    readonly attempt: number
    readonly round?: number
  }
  readonly diagnosis: StepResult
  readonly answer?: string
  readonly history: readonly unknown[]
}

export const STATE_SCHEMA_VERSION = 1
export const STATE_FILE = 'state.json'
export const FROZEN_WORKFLOW = 'workflow.yaml'
/** The run's effective configuration, frozen at start (replaced only by `--reconfigure`). */
export const FROZEN_CONFIGURATION = 'configuration.yaml'
/** The run's telemetry, when it is on: written by `../telemetry`, archived with the run. */
export const TELEMETRY_FILE = 'telemetry.jsonl'

/** `skipped`: the step's `when` did not match when it was about to start; it produces no outputs. */
export type StepState = 'pending' | 'running' | 'skipped' | 'exhausted' | StepStatus
export type RunState = 'running' | 'done' | 'failed' | 'parked'
export type RunHost = 'pair-run' | 'session' | 'claude-workflow'
/** A held card ends the current invocation while the stored run remains resumable. */
export type RunEndStatus = Exclude<RunState, 'running'> | 'skipped'

export type EngineOutcome = {
  readonly id: string
  readonly summary: string
} & (
  | {
      readonly status: Exclude<StepStatus, 'ok'>
      readonly rule: EscalationRule
      readonly round?: number
      readonly reason?: string
    }
  | {
      readonly status: 'exhausted'
      readonly round: number
      readonly rule?: EscalationRule
      readonly reason: 'loop-max' | 'loop-condition'
    }
)

export interface StepExecutionIdentity {
  readonly host?: RunHost | undefined
  readonly model?: string | undefined
  readonly engine?: string | undefined
  readonly sessionId?: string | undefined
  /** In-session handles are usable only by the lease that recorded them. */
  readonly sessionLeaseHash?: string | undefined
}

export const executionOf = ({
  host,
  model,
  engine,
  sessionId,
  sessionLeaseHash,
}: StepExecutionIdentity) => ({
  ...(host !== undefined && { host }),
  ...(model !== undefined && { model }),
  ...(engine !== undefined && { engine }),
  ...(sessionId !== undefined && { sessionId }),
  ...(sessionLeaseHash !== undefined && { sessionLeaseHash }),
})

/** A received result a run limit left without its gates, confirmation or supervision. */
export interface PendingResult {
  readonly result: StepResult
  readonly execution: StepExecutionIdentity
}

export interface StepRecord extends StepExecutionIdentity {
  readonly state: StepState
  /** Original alignment inputs and verified paths for an opted-in resolver. */
  readonly conflict?: { readonly paths: readonly string[] }
  readonly findingCounts?: FindingCounts
  readonly interrupted?: true
  readonly contextFallback?: string
  readonly round?: number
  /** How many times the step was launched in this run. */
  readonly executions?: number
  readonly attempts?: readonly FaultAttempt[]
  /** Process retries still available for this running or interrupted execution. */
  readonly remainingRetries?: number
  /** #918: waiting for a new attempt, its number and when it is due. */
  readonly waitingForRetry?: { readonly attempt: number; readonly at: string }
  readonly summary?: string
  readonly reason?: string
  readonly detail?: string
  readonly outputs?: Readonly<Record<string, unknown>>
  /** A confirmed result waiting for the host's Ready transition. */
  readonly pendingSuccess?: StepResult
  readonly pendingResult?: PendingResult
  /** Selection status before a Ready transition whose staged result became stale. */
  readonly retryBoardStatus?: string
  readonly supervisorPrompt?: string
}

export interface FindingCounts {
  readonly open: number
  readonly blockingOpen?: number
  readonly resolved: number
  readonly new: number
}

/** The card's eligibility when a step launched; an ineligible one suggests parking the run. */
export type EligibilityRecord = Eligibility & {
  readonly step: string
  readonly round?: number
  readonly at: string
  readonly suggested?: 'parked'
  readonly worktree?: string
}

export interface GateTimeoutFallback {
  readonly ms: number
  readonly source: 'PAIR_GATE_TIMEOUT_MS' | 'default'
}

/** `state.json`: the only source for `next`. */
export interface RunStateFile {
  readonly schemaVersion: typeof STATE_SCHEMA_VERSION
  readonly workflow: { readonly name: string; readonly hash: string }
  readonly card: string
  readonly fanoutChild?: string
  /** Run directory ID of the parent that created this fan-out child. */
  readonly parentRun?: string
  /** Labels used for configuration selection when this run started. */
  readonly cardLabels?: readonly string[]
  /** Allocated before the first escalation comment and preserved on resume. */
  readonly instanceId?: string
  readonly telemetryDirectory?: string
  /** Present when the run froze a configuration; `override` is the `--config-override` applied, as given. */
  readonly configuration?: { readonly hash: string; readonly override?: unknown } | undefined
  /** Gate command budget selected by the host at run start. */
  readonly gateTimeoutFallback?: GateTimeoutFallback
  readonly steps: Readonly<Record<string, StepRecord>>
  readonly findingCounts?: Readonly<Record<string, Readonly<Record<number, FindingCounts>>>>
  readonly loops?: Readonly<Record<string, LoopRecord>>
  readonly latest?: Readonly<Record<string, unknown>>
  readonly replay?: StepReplay
  readonly returns?: Readonly<Record<string, number>>
  readonly unchangedReturns?: Readonly<Record<string, boolean>>
  /** #830: automatic resumes per stopped step (budget AUTO_RESUME_RETRIES). */
  readonly autoResumes?: Readonly<Record<string, number>>
  /** Why each `when` step ran or was skipped, per step, round and attempt; append-only. */
  readonly decisions?: Readonly<Record<string, readonly WhenDecision[]>>
  readonly prRisk?: { readonly pr: number; readonly head: string; readonly tier: string }
  readonly eligibility?:
    | {
        readonly reference?: TrackedCard
        readonly boundaries: readonly EligibilityRecord[]
      }
    | undefined
}

export function executionHistory(previous?: StepRecord) {
  const { executions, attempts, waitingForRetry } = previous ?? {}
  return {
    ...(waitingForRetry !== undefined && { waitingForRetry }),
    ...(executions !== undefined && { executions }),
    ...(attempts !== undefined && { attempts }),
  }
}

export interface LoopRecord {
  readonly round: number
  readonly max: number
  readonly exhausted?: boolean
  readonly validationReturn?: boolean
  readonly fixLaunches?: number
  readonly grants?: readonly { readonly rounds: number; readonly by: string; readonly at: string }[]
  readonly untilResult?: Readonly<Record<string, unknown>>
  readonly untilHistory?: readonly LoopObservation[]
  readonly untilHistoryOffset?: number
  /** The last completed child survives resets of the current round's step records. */
  readonly lastChild?: StepExecutionIdentity & { readonly id: string; readonly round: number }
}

/** A step ready to launch: the skill, its options and the inputs it receives. */
export interface StepLaunch {
  readonly id: string
  readonly kind: KindName
  /** Cards emitted by an earlier step when this step is a fan-out. */
  readonly each?: { readonly cards: readonly string[]; readonly steps?: readonly string[] }
  readonly uses: string
  readonly args?: Readonly<Record<string, string>>
  /** Resolved by `next`; a caller constructing a launch can omit it for an ordinary step. */
  readonly interactive?: boolean
  readonly context?: ContextMode
  readonly prompt?: { readonly text: string; readonly at: PromptPosition }
  /** A script the host runs in place of an agent. */
  readonly script?: Script
  /** Why the previous attempt's result was rejected, for the retry prompt. */
  readonly feedback?: string
  readonly handoff?: string
  readonly previousAgent?: StepExecutionIdentity
  readonly interrupted?: true
  readonly with: Readonly<Record<string, unknown>>
  readonly assignment?: ResolvedAssignment
  /** Validation the host runs after the step ends `ok`. */
  readonly gates?: readonly string[]
  readonly inputs: Readonly<Record<string, unknown>>
  /** What the step declares in `inputs` and `outputs`, on top of its kind's contract. */
  readonly contract?: { readonly inputs?: JsonSchema; readonly outputs?: JsonSchema }
  readonly timeoutMinutes?: number
  readonly retries?: number
  /** The number of this execution of the step in the run: 1 the first time. */
  readonly attempt: number
  readonly round?: number
  readonly startState?: CardState
  readonly confirmState?: CardState
  readonly pendingSuccess?: StepResult
  readonly pendingResult?: PendingResult
  readonly exhaustedFault?: FaultAttempt
  readonly retryBoardStatus?: string

  /** Distinguishes a replay from earlier executions that used the same inputs. */
  readonly replayAttempt?: number
}

/** Who a run is: its id (the name of its directory), its workflow and its card. */
export interface RunIdentity {
  readonly run: string
  readonly workflow: string
  readonly card: string
}

/** Refresh inputs at a step boundary without rerunning the completed prefix. */
export interface StepReplay {
  readonly from: string
  readonly inputs: Readonly<Record<string, unknown>>
}

export interface StartOptions {
  readonly card: string
  readonly cardLabels?: readonly string[]
  readonly gateTimeoutFallback?: GateTimeoutFallback
  /** Archive what the run directory holds and start over. */
  readonly restart?: boolean
  /** The clock, for the name of the archive. */
  readonly now?: Date
  /** The effective configuration (already validated) the run freezes; `override` is recorded in `state.json`. */
  readonly configuration?: { readonly text: string; readonly override?: unknown }
  /** Replace the frozen configuration with `configuration`; steps already `ok` stay `ok`. */
  readonly reconfigure?: boolean
  readonly moreRounds?: number
  readonly requestedBy?: string
  readonly replay?: StepReplay
  /** Check the steps a resume would reopen before saving their new state. */
  readonly checkResume?: (state: RunStateFile, workflow: Workflow) => void | Promise<void>
}

export interface Started {
  /** `complete`: every step is already `ok`; nothing will run. */
  readonly status: 'started' | 'resumed' | 'complete' | 'parked' | 'failed'
  readonly warnings: readonly string[]
  /** A telemetry replacement failed. A host can report it once for the whole launch. */
  readonly telemetryWarning?: string
}

export type Halt = 'failed' | 'parked'

export type ReadCardFacts = (filter: Filter) => Promise<CardFacts>
export type LaunchCheck = (launch: StepLaunch) => Promise<string | undefined>
export type LaunchControl = {
  check?: LaunchCheck | undefined
  approval?: string | undefined
  /** Steps this process launched and has not yet recorded: never returned again by `next`. */
  inFlight?: Iterable<string> | undefined
}
export type LaunchContext = LaunchControl & { state: RunStateFile }

export interface NextLaunch {
  readonly ready: readonly StepLaunch[]
  readonly run: RunState
  readonly limit?: LimitReason
  readonly held?: SkippedStep & { readonly summary: string }
}

/** A step the run passed over because its `when` did not match. */
export interface SkippedStep {
  readonly id: string
  readonly kind: KindName
  readonly decision?: WhenDecision
}

export type ContextSource = StepExecutionIdentity & Pick<Step, 'id' | 'kind'> & { round?: number }

export interface Advance {
  readonly state: RunStateFile
  readonly outer: Step
  readonly child: Step
  readonly status: StepStatus
  readonly outputs: Record<string, unknown>
}
export interface Progress {
  steps: Record<string, StepRecord>
  loops: RunStateFile['loops']
  exhaustion?: Extract<EngineOutcome, { status: 'exhausted' }>
}

export interface LoopObservation {
  readonly round: number
  readonly status: StepStatus
  readonly outputs: Readonly<Record<string, unknown>>
}

export interface LoopPromptContext {
  readonly prompt: string
  readonly current: LoopObservation
  readonly history: readonly LoopObservation[]
  readonly inputs: Readonly<Record<string, unknown>>
}

export type UntilEvaluator = (context: LoopPromptContext) => Promise<boolean>

export type RecordOptions = StepExecutionIdentity & {
  readonly output?: string | undefined
  readonly prRiskTier?: string | undefined
  readonly readPrRiskTier?: ((loopCompleted: boolean) => Promise<string | undefined>) | undefined
  readonly invalidatePendingSuccess?: boolean | undefined
  readonly evaluateUntil?: UntilEvaluator
  readonly attempt?: number | undefined
  readonly recoveredDirective?: unknown
}
