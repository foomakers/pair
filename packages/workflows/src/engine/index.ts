import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { readResult } from '../dispatch'
import {
  ENGINE_CREDITS_EXHAUSTED,
  LOOP_CONDITION_FAULT,
  isCreditExhausted,
  type Diagnosis,
  type FaultAttempt,
  type StepFaults,
} from '../diagnosis'
import {
  addressedSteps,
  assignmentFor,
  cardStateOf,
  cardStateToConfirm,
  escalationAction,
  firstWordBeyond,
  parseWorkflow,
  untilMax,
  untilOnMax,
  untilStep,
  type CardState,
  type ContextMode,
  type EscalationRule,
  type KindName,
  type PromptPosition,
  type ResolvedAssignment,
  ancestorsOf,
  dependenciesOf,
  type Step,
  type When,
  type Workflow,
} from '../grammar'
import { parseFrozenConfiguration, type Configuration } from '../configuration'
import {
  fieldsOf,
  interactiveOf,
  kindOf,
  MAX_HANDOFF_WORDS,
  settle,
  type StepKind,
  type StepResult,
  type StepStatus,
} from '../kinds'
import { effectiveSelection, matches, type CardFacts, type Filter } from '../select'
import { migrateTelemetryStatuses } from '../telemetry/legacy-status'

/**
 * The disk, as the engine needs it: the run directory and nothing else. A structural subset of the
 * host's file-system service, so the package imports no `fs` and a test passes an in-memory one.
 */
export interface RunFiles {
  existsSync(path: string): boolean
  readFileSync(path: string): string
  writeFile(path: string, content: string): Promise<void>
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>
  rename(from: string, to: string): Promise<void>
  statSync?(path: string): { mode: number }
  chmod?(path: string, mode: number): Promise<void>
  unlink?(path: string): Promise<void>
}

/** One run: `.pair/working/runs/<run-id>/` of the main checkout. */
export interface RunDirectory {
  readonly files: RunFiles
  readonly dir: string
  /** Observes explicit escalation and loop exhaustion after the engine saves the outcome. */
  readonly observeOutcome?: (outcome: EngineOutcome) => void
  readonly evaluateUntil?: UntilEvaluator
  readonly supervise?: (event: SupervisorEvent) => Promise<unknown>
  /** Observes step lifecycle for a watching supervisor. */
  readonly emit?: (event: WatchEvent) => void
  /** Watch mode: a directive the watcher sent without a block, applied at the next step outcome. */
  readonly takeProactive?: () => Promise<unknown>
}

import type { WatchEvent } from './watch'
export type { WatchEvent }
export { createEventQueue } from './watch'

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

const executionOf = ({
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

export interface StepRecord extends StepExecutionIdentity {
  readonly state: StepState
  readonly findingCounts?: FindingCounts
  readonly interrupted?: true
  readonly contextFallback?: string
  readonly round?: number
  /** How many times the step was launched in this run. */
  readonly executions?: number
  readonly attempts?: readonly FaultAttempt[]
  /** Process retries still available for this running or interrupted execution. */
  readonly remainingRetries?: number
  readonly summary?: string
  readonly reason?: string
  readonly detail?: string
  readonly outputs?: Readonly<Record<string, unknown>>
  /** A confirmed result waiting for the host's Ready transition. */
  readonly pendingSuccess?: StepResult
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

/** `state.json`: the only source for `next`. */
export interface RunStateFile {
  readonly schemaVersion: typeof STATE_SCHEMA_VERSION
  readonly workflow: { readonly name: string; readonly hash: string }
  readonly card: string
  readonly fanoutChild?: string
  /** Labels used for configuration selection when this run started. */
  readonly cardLabels?: readonly string[]
  /** Allocated before the first escalation comment and preserved on resume. */
  readonly instanceId?: string
  /** Present when the run froze a configuration; `override` is the `--config-override` applied, as given. */
  readonly configuration?: { readonly hash: string; readonly override?: unknown } | undefined
  readonly steps: Readonly<Record<string, StepRecord>>
  readonly findingCounts?: Readonly<Record<string, Readonly<Record<number, FindingCounts>>>>
  readonly loops?: Readonly<Record<string, LoopRecord>>
  readonly latest?: Readonly<Record<string, unknown>>
  readonly replay?: StepReplay
  readonly returns?: Readonly<Record<string, number>>
  readonly unchangedReturns?: Readonly<Record<string, boolean>>
  readonly prRisk?: { readonly pr: number; readonly head: string; readonly tier: string }
}

function executionHistory(previous?: StepRecord) {
  const { executions, attempts } = previous ?? {}
  return {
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
  readonly prompt?: string
  readonly promptAt?: PromptPosition
  readonly handoff?: string
  readonly previousAgent?: StepExecutionIdentity
  readonly interrupted?: true
  readonly with: Readonly<Record<string, unknown>>
  readonly assignment?: ResolvedAssignment
  /** Validation the host runs after the step ends `ok`. */
  readonly gates?: readonly string[]
  readonly inputs: Readonly<Record<string, unknown>>
  readonly timeoutMinutes?: number
  readonly retries?: number
  readonly riskFloor?: string
  /** The number of this execution of the step in the run: 1 the first time. */
  readonly attempt: number
  readonly round?: number
  readonly startState?: CardState
  readonly confirmState?: CardState
  readonly pendingSuccess?: StepResult
  readonly exhaustedFault?: FaultAttempt
  readonly retryBoardStatus?: string

  /** Distinguishes a replay from earlier executions that used the same inputs. */
  readonly replayAttempt?: number
}

export const hashOf = (text: string): string =>
  `sha256:${createHash('sha256').update(text).digest('hex')}`

function existingMode(files: RunFiles, path: string): number | undefined {
  if (files.chmod === undefined || !files.existsSync(path)) return undefined
  return files.statSync?.(path).mode
}

/** Temp file, then rename: a reader never sees half a file. */
export async function writeAtomic(
  files: RunFiles,
  path: string,
  content: string,
  { preserveMode = false }: { preserveMode?: boolean } = {},
): Promise<void> {
  const temp = `${path}.tmp`
  const mode = preserveMode ? existingMode(files, path) : undefined
  await files.writeFile(temp, content)
  try {
    if (mode !== undefined) await files.chmod?.(temp, mode & 0o777)
    await files.rename(temp, path)
  } catch (error) {
    if (mode !== undefined) await files.unlink?.(temp).catch(() => undefined)
    throw error
  }
}

const writeState = (run: RunDirectory, state: RunStateFile): Promise<void> =>
  writeAtomic(run.files, join(run.dir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`, {
    preserveMode: true,
  })

/** Settle a reserved empty fan-out without manufacturing an agent result. */
export async function skipEmptyFanout(run: RunDirectory, step: StepLaunch): Promise<void> {
  if (step.each === undefined || step.each.cards.length !== 0)
    throw new Error('Only an empty fan-out may be skipped')
  const state = requireState(run)
  if (state.steps[step.id]?.state !== 'running') throw new Error('Fan-out is not running')
  const group = Object.fromEntries(
    (step.each.steps ?? [])
      .filter(id => id !== step.id)
      .map(id => [id, { state: 'skipped' as const, summary: 'no cards produced' }]),
  )
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      ...group,
      [step.id]: { ...state.steps[step.id], state: 'skipped', summary: 'no cards produced' },
    },
  })
}

/** Settle the rest of an expanded include after its child runs finish. */
export async function finishFanoutGroup(run: RunDirectory, step: StepLaunch): Promise<void> {
  const ids = (step.each?.steps ?? []).filter(id => id !== step.id)
  if (!ids.length) return
  const state = requireState(run)
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      ...Object.fromEntries(
        ids.map(id => [id, { state: 'skipped', summary: 'executed in child runs' }]),
      ),
    },
  })
}

/** Record the host's aggregate outcome, which is not an individual step-kind result. */
export async function recordFanout(
  run: RunDirectory,
  step: StepLaunch,
  result: StepResult,
): Promise<void> {
  const state = requireState(run)
  if (state.steps[step.id]?.state !== 'running') throw new Error('Fan-out is not running')
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      [step.id]: {
        ...state.steps[step.id],
        state: result.status,
        summary: result.summary,
        ...(result.reason && { reason: result.reason }),
      },
    },
  })
}

async function copyFanoutFiles(parent: RunDirectory, child: RunDirectory, text: string) {
  await parent.files.mkdir(child.dir, { recursive: true })
  await writeAtomic(parent.files, join(child.dir, FROZEN_WORKFLOW), text)
  const configuration = join(parent.dir, FROZEN_CONFIGURATION)
  if (parent.files.existsSync(configuration))
    await writeAtomic(
      parent.files,
      join(child.dir, FROZEN_CONFIGURATION),
      parent.files.readFileSync(configuration),
    )
}

/** Open a durable child run for one card and one fan-out step. */
export async function openFanoutRun(
  parent: RunDirectory,
  step: StepLaunch,
  card: string,
): Promise<RunDirectory> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(card) || card.includes('..'))
    throw new Error(`card-invalid: ${card}`)
  const state = requireState(parent)
  const workflow = frozenWorkflow(parent)
  const child = { files: parent.files, dir: join(dirname(parent.dir), `${workflow.name}-${card}`) }
  const text = parent.files.readFileSync(join(parent.dir, FROZEN_WORKFLOW))
  if (parent.files.existsSync(join(child.dir, STATE_FILE))) {
    const saved = requireState(child)
    if (
      saved.card !== card ||
      saved.fanoutChild !== step.id ||
      saved.workflow.hash !== state.workflow.hash
    )
      throw new Error(`fanout-run-conflict: ${child.dir}`)
    await start(child, { text, file: FROZEN_WORKFLOW }, { card })
    return child
  }
  await copyFanoutFiles(parent, child, text)
  const index = workflow.steps.findIndex(candidate => candidate.id === step.id)
  if (index < 0) throw new Error(`fanout-step-missing: ${step.id}`)
  const group = new Set(step.each?.steps ?? [step.id])
  const steps = Object.fromEntries(
    workflow.steps.map((candidate, i) => [
      candidate.id,
      i < index
        ? state.steps[candidate.id]
        : { state: group.has(candidate.id) ? 'pending' : 'skipped' },
    ]),
  ) as RunStateFile['steps']
  await writeState(child, { ...state, card, fanoutChild: step.id, steps })
  return child
}

function readState(run: RunDirectory): RunStateFile | undefined {
  const path = join(run.dir, STATE_FILE)
  if (!run.files.existsSync(path)) return undefined
  const state = JSON.parse(run.files.readFileSync(path)) as RunStateFile
  if (state.schemaVersion !== STATE_SCHEMA_VERSION)
    throw new Error(
      `run-state-unreadable: ${path} has schema version ${JSON.stringify(state.schemaVersion)}, ` +
        `this version reads ${String(STATE_SCHEMA_VERSION)} — start over with --restart`,
    )
  return state
}

export function findingCountsOf(
  run: RunDirectory,
  id: string,
  round?: number,
): FindingCounts | undefined {
  const state = readState(run)
  const step = state?.steps[id]
  if (round === undefined) return step?.findingCounts
  return (
    state?.findingCounts?.[id]?.[round] ?? (step?.round === round ? step.findingCounts : undefined)
  )
}

async function migrateStateStatuses(run: RunDirectory, state: RunStateFile): Promise<RunStateFile> {
  const legacyStatus: string = 'needs-human'
  const legacy = Object.entries(state.steps).filter(([, step]) => step.state === legacyStatus)
  if (legacy.length === 0) return state
  const steps = { ...state.steps }
  for (const [id, step] of legacy) steps[id] = { ...step, state: 'needs-decision' }
  const migrated = { ...state, steps }
  await writeState(run, migrated)
  return migrated
}

function legacyTelemetryReplacement(files: RunFiles, path: string): string | undefined {
  let text: string
  try {
    if (!files.existsSync(path)) return undefined
    text = files.readFileSync(path)
  } catch {
    // Optional telemetry that cannot be read has no status we can migrate.
    return undefined
  }
  const migrated = migrateTelemetryStatuses(text)
  return migrated === text ? undefined : migrated
}

export function hasLegacyRunTelemetry(run: RunDirectory): boolean {
  return legacyTelemetryReplacement(run.files, join(run.dir, TELEMETRY_FILE)) !== undefined
}

/** Re-read and replace legacy telemetry while the caller holds the run lock. */
export async function migrateRunTelemetry(run: RunDirectory): Promise<string | undefined> {
  const path = join(run.dir, TELEMETRY_FILE)
  const replacement = legacyTelemetryReplacement(run.files, path)
  if (replacement === undefined) return undefined
  try {
    await writeAtomic(run.files, path, replacement, { preserveMode: true })
  } catch (error) {
    return `telemetry was not written: ${String(error)} — the run goes on without it`
  }
  return undefined
}

export function requireState(run: RunDirectory): RunStateFile {
  const state = readState(run)
  if (state === undefined) throw new Error(`run-not-started: no ${STATE_FILE} in ${run.dir}`)
  return state
}

/** Who a run is: its id (the name of its directory), its workflow and its card. */
export interface RunIdentity {
  readonly run: string
  readonly workflow: string
  readonly card: string
}

export function identityOf(run: RunDirectory): RunIdentity {
  const { workflow, card } = requireState(run)
  return { run: basename(run.dir), workflow: workflow.name, card }
}

export async function escalationCommentTarget(
  run: RunDirectory,
  { id, round, status }: EngineOutcome,
): Promise<{ card: string; marker: string }> {
  const state = requireState(run)
  const instanceId = state.instanceId ?? randomUUID()
  if (state.instanceId === undefined) await writeState(run, { ...state, instanceId })
  const key = hashOf(JSON.stringify([instanceId, id, round, status]))
  return { card: state.card, marker: `<!-- pair:workflow-escalation ${key} -->` }
}

/** The frozen copy, parsed. It was valid when `start` froze it. */
export function frozenWorkflow(run: RunDirectory): Workflow {
  const path = join(run.dir, FROZEN_WORKFLOW)
  const text = run.files.readFileSync(path)
  const { workflow, errors } = parseWorkflow(
    text,
    join(run.dir, `${requireState(run).workflow.name}.yaml`),
    true,
  )
  if (workflow === undefined)
    throw new Error(`run-state-unreadable: ${path}: ${errors[0]?.problem ?? 'invalid'}`)
  return workflow
}

/** Refresh inputs at a step boundary without rerunning the completed prefix. */
export interface StepReplay {
  readonly from: string
  readonly inputs: Readonly<Record<string, unknown>>
}

export interface StartOptions {
  readonly card: string
  readonly cardLabels?: readonly string[]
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

/** The frozen configuration of a run, when it has one. */
export function frozenConfiguration(run: RunDirectory): string | undefined {
  const path = join(run.dir, FROZEN_CONFIGURATION)
  return run.files.existsSync(path) ? run.files.readFileSync(path) : undefined
}

function parsedFrozenConfiguration(run: RunDirectory) {
  const text = frozenConfiguration(run)
  return text === undefined
    ? undefined
    : parseFrozenConfiguration(text, join(run.dir, FROZEN_CONFIGURATION))
}

/** The host checks that the copy it froze still parses before it launches steps. */
export function effectiveConfiguration(run: RunDirectory): Configuration | undefined {
  const parsed = parsedFrozenConfiguration(run)
  if (parsed !== undefined && parsed.configuration === undefined) {
    const path = join(run.dir, FROZEN_CONFIGURATION)
    throw new Error(`run-state-unreadable: ${path}: ${parsed.errors[0]?.problem ?? 'invalid'}`)
  }
  return parsed?.configuration
}

const configurationRecord = (c: NonNullable<StartOptions['configuration']>) => ({
  hash: hashOf(c.text),
  ...(c.override !== undefined && { override: c.override }),
})

function loopMax(text: string | undefined, step: Step): number {
  if (text === undefined) return untilMax(step) ?? 1
  const parsed = parseFrozenConfiguration(text, 'configuration.yaml')
  if (parsed.configuration === undefined)
    throw new Error('run-state-unreadable: frozen configuration is invalid')
  return parsed.configuration.steps?.[step.id]?.max ?? untilMax(step) ?? 1
}

export interface Started {
  /** `complete`: every step is already `ok`; nothing will run. */
  readonly status: 'started' | 'resumed' | 'complete' | 'parked' | 'failed'
  readonly warnings: readonly string[]
  /** A telemetry replacement failed. A host can report it once for the whole launch. */
  readonly telemetryWarning?: string
}

async function archive(run: RunDirectory, now: Date): Promise<void> {
  const target = join(run.dir, 'archive', now.toISOString().replace(/[:.]/g, '-'))
  await run.files.mkdir(target, { recursive: true })
  for (const name of [
    STATE_FILE,
    FROZEN_WORKFLOW,
    FROZEN_CONFIGURATION,
    'configuration-history',
    TELEMETRY_FILE,
    'steps',
  ]) {
    const from = join(run.dir, name)
    if (run.files.existsSync(from)) await run.files.rename(from, join(target, name))
  }
}

/** What a resume says when the configuration that resolves now is not the one the run froze. */
function configurationWarnings(
  run: RunDirectory,
  state: RunStateFile,
  configuration: StartOptions['configuration'],
): string[] {
  if (configuration === undefined) return []
  if (state.configuration === undefined)
    return [
      'this run started with no configuration and keeps none — pass --reconfigure to apply the one that now resolves',
    ]
  return state.configuration.hash === hashOf(configuration.text)
    ? []
    : [
        `the configuration changed after this run started: the frozen copy in ${run.dir} is used — pass --reconfigure to replace it`,
      ]
}

/** `--reconfigure`: freezes the configuration that now resolves and re-bases the loops' max on it. */
async function reconfigured(
  run: RunDirectory,
  state: RunStateFile,
  configuration: NonNullable<StartOptions['configuration']>,
): Promise<RunStateFile> {
  const current = join(run.dir, FROZEN_CONFIGURATION)
  if (run.files.existsSync(current)) {
    const text = run.files.readFileSync(current)
    const history = join(run.dir, 'configuration-history', hashOf(text))
    await run.files.mkdir(history, { recursive: true })
    await writeAtomic(run.files, join(history, FROZEN_CONFIGURATION), text)
  }
  await writeAtomic(run.files, current, configuration.text)
  const loops = Object.fromEntries(
    Object.entries(state.loops ?? {}).map(([id, loop]) => {
      const step = frozenWorkflow(run).steps.find(one => one.id === id)
      if (step === undefined) return [id, loop]
      const configuredMax = loopMax(configuration.text, step) + (loop.validationReturn ? 1 : 0)
      const activeGrant = !loop.exhausted && (loop.grants?.length ?? 0) > 0
      return [id, { ...loop, max: activeGrant ? Math.max(loop.max, configuredMax) : configuredMax }]
    }),
  )
  return {
    ...state,
    configuration: configurationRecord(configuration),
    ...(state.loops !== undefined && { loops }),
  }
}

/** The loop parked at max, when `--more-rounds` may reopen it. */
function parkedLoop(state: RunStateFile, workflow: Workflow, moreRounds: number) {
  const stopped = stoppedLoop(workflow, state)
  if (stopped?.run !== 'parked') throw new Error('more-rounds-invalid: no loop is parked at max')
  if (!Number.isInteger(moreRounds) || moreRounds < 1)
    throw new Error('more-rounds-invalid: pass a positive integer')
  return stopped
}

/** `--more-rounds`: reopens the loop parked at max with the extra rounds granted. */
function withMoreRounds(
  state: RunStateFile,
  workflow: Workflow,
  options: StartOptions & { readonly moreRounds: number },
): RunStateFile {
  const { step, loop } = parkedLoop(state, workflow, options.moreRounds)
  const { id } = step
  const grants = [
    ...(loop.grants ?? []),
    {
      rounds: options.moreRounds,
      by: options.requestedBy ?? 'unknown',
      at: (options.now ?? new Date()).toISOString(),
    },
  ]
  const children = step.steps ?? []
  return {
    ...state,
    loops: {
      ...state.loops,
      [id]: {
        ...loop,
        round: loop.round + 1,
        max: loop.round + options.moreRounds,
        exhausted: false,
        untilHistoryOffset: loop.untilHistory?.length ?? 0,
        grants,
      },
    },
    steps: {
      ...state.steps,
      [id]: { state: 'running' },
      ...Object.fromEntries(
        children.map(child => [
          `${id}/${child.id}`,
          {
            state: 'pending',
            executions: 0,
            ...executionHistory(state.steps[`${id}/${child.id}`]),
          },
        ]),
      ),
    },
  }
}

/** The first unfinished step, when it is a loop stopped at max. */
export function stoppedLoop(workflow: Workflow, state: RunStateFile) {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  if (step?.kind !== 'loop') return undefined
  const loop = state.loops?.[step.id]
  if (!loop?.exhausted) return undefined
  const run = haltFor(step, state.steps[step.id]?.state, state.steps[step.id]?.reason)
  return run === undefined ? undefined : { step, loop, run }
}

/** The run must be of this card; a workflow edited since the start warns. */
function workflowWarnings(
  run: RunDirectory,
  state: RunStateFile,
  source: { readonly text: string; readonly file: string },
  card: string,
): string[] {
  if (state.card !== card)
    throw new Error(
      `run-mismatch: ${run.dir} is the run of card ${state.card}, not of card ${card} — pass another --run-id`,
    )
  return hashOf(source.text) === state.workflow.hash
    ? []
    : [`${source.file} changed after this run started: the frozen copy in ${run.dir} is used`]
}

/** The status a resumed run ends in without launching anything; undefined when steps remain. */
function settledStatus(
  workflow: Workflow,
  state: RunStateFile,
): 'failed' | 'parked' | 'complete' | undefined {
  if (Object.values(state.steps).some(step => step.reason === 'supervisor-kill')) return 'failed'
  if (processPause(state) !== undefined) return undefined
  const exhausted = stoppedLoop(workflow, state)
  if (exhausted !== undefined) return exhausted.run
  return runIsDone(workflow, state) &&
    !workflow.steps.some(step => retryContinuedFailure(step, state.steps[step.id]?.state))
    ? 'complete'
    : undefined
}

const runIsDone = ({ steps }: Workflow, state: RunStateFile): boolean =>
  steps.every(step => stepSettled(step, state.steps[step.id]?.state)) &&
  finalState(state, steps) === 'done'

export function completedRun(
  run: RunDirectory,
  identity: { card: string; workflow: string },
): boolean {
  const state = readState(run)
  return (
    state !== undefined &&
    state.card === identity.card &&
    state.workflow.name === identity.workflow &&
    settledStatus(frozenWorkflow(run), state) === 'complete'
  )
}

// Older runs saved the failed transition and the original agent result separately.
const legacyReadyFailure = (saved: StepRecord) =>
  saved.state === 'failed' &&
  saved.reason === 'result-not-confirmed' &&
  /^card state .+ not set: /.test(saved.detail ?? '')

function pendingTransitionResult(
  run: RunDirectory,
  step: Step,
  saved?: StepRecord,
): StepResult | undefined {
  if (saved === undefined || step.kind === 'loop') return undefined
  if (saved.pendingSuccess !== undefined) return saved.pendingSuccess
  if (cardStateOf(step)?.state !== 'Ready' || !legacyReadyFailure(saved)) return undefined
  const log = join(resultDir(run, step.id, undefined), 'output.log')
  if (!run.files.existsSync(log)) return undefined
  const result = readResult(run.files.readFileSync(log), kindOf(step.kind))
  return result.status === 'ok' ? result : undefined
}

function stagedBoardStatus(
  run: RunDirectory,
  state: RunStateFile,
  steps: readonly Step[],
): string | undefined {
  for (const step of steps) {
    const saved = state.steps[step.id]
    const status =
      saved?.retryBoardStatus ?? pendingTransitionResult(run, step, saved)?.['boardStatus']
    if (typeof status === 'string') return status
  }
  return undefined
}

/** The board status used to reselect unfinished refinement or a staged transition. */
export function pendingBoardStatus(
  run: RunDirectory,
  identity: { card: string; workflow: string },
  draftBoardStatus?: string,
): string | undefined {
  const state = readState(run)
  if (state?.card !== identity.card || state.workflow.name !== identity.workflow) return undefined
  const workflow = frozenWorkflow(run)
  const { steps } = workflow
  const staged = stagedBoardStatus(run, state, steps)
  if (staged !== undefined) return staged
  if (
    draftBoardStatus !== undefined &&
    steps.some(step => {
      const saved = state.steps[step.id]
      return (
        (step.kind === 'refine-story' || step.kind === 'plan-tasks') &&
        saved !== undefined &&
        saved.state !== 'skipped' &&
        (saved.state === 'ok' || Boolean(saved.executions))
      )
    }) &&
    settledStatus(workflow, state) !== 'complete'
  )
    return draftBoardStatus
  return undefined
}

/** The latest successful refinement before a task-planning step. */
export function priorRefinement(
  run: RunDirectory,
  id: string,
): { outputs: StepRecord['outputs']; classify: boolean } | undefined {
  const state = requireState(run)
  let refinement: { outputs: StepRecord['outputs']; classify: boolean } | undefined
  for (const step of addressedSteps(frozenWorkflow(run))) {
    if (step.id === id) break
    const saved = state.steps[step.id]
    if (step.kind === 'refine-story' && saved?.state === 'ok')
      refinement = { outputs: saved.outputs, classify: step.with?.['classify'] !== false }
  }
  return refinement
}

async function resume(
  run: RunDirectory,
  existing: RunStateFile,
  source: { readonly text: string; readonly file: string },
  options: StartOptions,
): Promise<Started> {
  const warnings = workflowWarnings(run, existing, source, options.card)
  const saved = await migrateStateStatuses(run, existing)
  const telemetryWarning = await migrateRunTelemetry(run)
  const diagnostics = { warnings, ...(telemetryWarning !== undefined && { telemetryWarning }) }
  let state = saved
  const workflow = frozenWorkflow(run)
  const { configuration } = options
  if (options.moreRounds !== undefined) parkedLoop(state, workflow, options.moreRounds)
  if (configuration !== undefined && options.reconfigure === true)
    state = await reconfigured(run, state, configuration)
  else warnings.push(...configurationWarnings(run, state, configuration))
  if (options.moreRounds !== undefined)
    state = withMoreRounds(state, workflow, { ...options, moreRounds: options.moreRounds })
  if (options.replay !== undefined) state = replayFrom(run, state, options.replay)
  const settled = settledStatus(workflow, state)
  if (settled === undefined) {
    const reopened = { ...state, steps: reopenedSteps(run, state, workflow) }
    await options.checkResume?.(reopened, workflow)
    await writeState(run, reopened)
    return { status: 'resumed', ...diagnostics }
  }
  if (state !== saved) await writeState(run, state)
  return { status: settled, ...diagnostics }
}

function replayFrom(run: RunDirectory, state: RunStateFile, replay: StepReplay): RunStateFile {
  const steps = frozenWorkflow(run).steps
  const from = steps.findIndex(step => step.id === replay.from)
  if (from < 0) throw new Error('run-replay-invalid: expected a top-level step')
  const records = { ...state.steps }
  const loops = { ...state.loops }
  for (const step of steps.slice(from)) {
    records[step.id] = { state: 'pending', ...executionHistory(records[step.id]) }
    if (step.kind === 'loop') {
      loops[step.id] =
        returnedLoop(frozenWorkflow(run), step.id) && loops[step.id] !== undefined
          ? loops[step.id]!
          : { round: 1, max: loopMax(frozenConfiguration(run), step) }
      for (const child of step.steps ?? []) {
        const id = `${step.id}/${child.id}`
        records[id] = { state: 'pending', ...executionHistory(records[id]) }
      }
    }
  }
  return { ...state, steps: records, loops, latest: {}, replay }
}

// A failed fix or an interrupted fix/final gate retries earlier failed reviews.
function retryEarlierReviews(state: RunStateFile, step?: Step, last?: Step): boolean {
  if (step === undefined) return false
  const status = state.steps[step.id]?.state
  const interrupted = status === 'pending' || status === 'running'
  if (step.kind === 'fix') return status === 'failed' || interrupted
  return step === last && step.kind === 'gate' && interrupted
}

// An interrupted or stopped step runs again. Continued outcomes usually stay recorded.
// A finished run or a failed final gate also retries top-level continued failures.
function reopenedSteps(
  run: RunDirectory,
  state: RunStateFile,
  workflow: Workflow,
): Record<string, StepRecord> {
  const topLevel = new Set(workflow.steps.map(step => step.id))
  const steps = new Map(addressedSteps(workflow).map(step => [step.id, step]))
  const last = workflow.steps.at(-1)
  const failedFinalGate = last?.kind === 'gate' && state.steps[last.id]?.state === 'failed'
  const stoppedAt = workflow.steps.findIndex(
    step => !stepSettled(step, state.steps[step.id]?.state),
  )
  const retryReview = retryEarlierReviews(state, workflow.steps[stoppedAt], last)
  const retryFailedSteps =
    runIsDone(workflow, state) || failedFinalGate
      ? topLevel
      : new Set(
          workflow.steps
            .filter(
              (step, index) =>
                step === last || (retryReview && index < stoppedAt && step.kind === 'review'),
            )
            .map(step => step.id),
        )
  return Object.fromEntries(
    Object.entries(state.steps).map(([id, saved]) => {
      const step = steps.get(id)
      const child = !topLevel.has(id)
      if (preserveOnResume(saved, step, child, retryFailedSteps.has(id))) return [id, saved]
      return [id, reopenStep(run, saved, child ? undefined : step, step?.retries)]
    }),
  )
}

function preserveOnResume(
  saved: StepRecord,
  step: Step | undefined,
  child: boolean,
  retry: boolean,
) {
  if (pausesForProcess(saved.reason)) return false
  if (saved.state === 'ok') return true
  return (
    saved.state !== 'skipped' &&
    (saved.state !== 'failed' || !retry) &&
    step !== undefined &&
    (child ? childSettled(step, saved.state) : stepSettled(step, saved.state))
  )
}

function legacyBudget(saved: StepRecord, retries: number | undefined): number | undefined {
  if (saved.state !== 'running' || retries === undefined) return undefined
  // Older states only recorded the fault attempts. Count the consecutive faults before
  // the interrupted attempt in this round, up to the configured budget.
  let remaining = retries
  let expected = (saved.executions ?? 1) - 1
  for (const fault of (saved.attempts ?? []).slice().reverse()) {
    if (fault.attempt > expected) continue
    if (remaining === 0 || fault.round !== saved.round || fault.attempt !== expected) break
    remaining--
    expected--
  }
  return remaining
}

/** A finalized attempt has a fault at its launch number. A reserved retry has the next number. */
function exhaustedFault(saved: StepRecord | undefined, retries: number | undefined) {
  if (saved?.state !== 'running') return undefined
  const fault = saved.attempts?.at(-1)
  if (fault === undefined || fault.attempt !== saved.executions || fault.round !== saved.round)
    return undefined
  return (saved.remainingRetries ?? legacyBudget(saved, retries) ?? 0) === 0 ? fault : undefined
}

function reopenStep(
  run: RunDirectory,
  saved: StepRecord,
  step: Step | undefined,
  retries: number | undefined,
): StepRecord {
  if (exhaustedFault(saved, retries)) return saved
  const pendingSuccess =
    step === undefined ? saved.pendingSuccess : pendingTransitionResult(run, step, saved)
  const remainingRetries = saved.remainingRetries ?? legacyBudget(saved, retries)
  return {
    state: 'pending',
    ...executionHistory(saved),
    ...interruptedOf(saved),
    ...(remainingRetries !== undefined && { remainingRetries }),
    ...retryBoardStatusOf(saved),
    ...(pendingSuccess !== undefined && {
      pendingSuccess,
      ...executionOf(saved),
      ...fallbackOf(saved),
    }),
  }
}

function returnedLoop(workflow: Workflow, id: string): boolean {
  const index = workflow.steps.findIndex(step => step.id === id)
  return workflow.steps.some((step, end) => {
    const from = workflow.steps.findIndex(candidate => candidate.id === step.return?.step)
    return step.return !== undefined && from <= index && index < end
  })
}

/** The state of a run that has not launched anything. */
function initialState(workflow: Workflow, text: string, options: StartOptions): RunStateFile {
  const { configuration } = options
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    workflow: { name: workflow.name, hash: hashOf(text) },
    card: options.card,
    ...(options.cardLabels !== undefined && { cardLabels: options.cardLabels }),
    ...(configuration !== undefined && { configuration: configurationRecord(configuration) }),
    steps: Object.fromEntries(
      workflow.steps.flatMap(step => [
        [step.id, { state: 'pending' as const }],
        ...(step.steps ?? []).map(
          child => [`${step.id}/${child.id}`, { state: 'pending' as const }] as const,
        ),
      ]),
    ),
    ...(workflow.steps.some(step => step.kind === 'loop') && {
      loops: Object.fromEntries(
        workflow.steps
          .filter(step => step.kind === 'loop')
          .map(step => [
            step.id,
            {
              round: 1,
              max: loopMax(configuration?.text, step) + (returnedLoop(workflow, step.id) ? 1 : 0),
              ...(returnedLoop(workflow, step.id) && { validationReturn: true }),
            },
          ]),
      ),
      latest: {},
    }),
  }
}

/**
 * Opens the run: on an empty directory it freezes the workflow and writes the initial state; on an
 * existing one it resumes from the first step that is not `ok`. `source.text` is a validated workflow.
 */
export async function start(
  run: RunDirectory,
  source: { readonly text: string; readonly file: string },
  options: StartOptions,
): Promise<Started> {
  // A restart never reads the state it replaces: one this version cannot read is archived like any other.
  const existing = options.restart === true ? undefined : readState(run)
  if (existing !== undefined) return resume(run, existing, source, options)
  if (options.moreRounds !== undefined)
    throw new Error('more-rounds-invalid: no parked loop exists')
  const { workflow, errors } = parseWorkflow(source.text, source.file, true)
  if (workflow === undefined)
    throw new Error(`workflow-invalid: ${errors[0]?.problem ?? source.file}`)
  if (run.files.existsSync(join(run.dir, STATE_FILE))) await archive(run, options.now ?? new Date())
  await run.files.mkdir(run.dir, { recursive: true })
  await writeAtomic(run.files, join(run.dir, FROZEN_WORKFLOW), source.text)
  const { configuration } = options
  if (configuration !== undefined)
    await writeAtomic(run.files, join(run.dir, FROZEN_CONFIGURATION), configuration.text)
  await writeState(run, initialState(workflow, source.text, options))
  return { status: 'started', warnings: [] }
}

function mergeOutputs(
  ...sources: (Readonly<Record<string, unknown>> | undefined)[]
): Record<string, unknown> {
  const merged: Record<string, unknown> = {}
  for (const source of sources) {
    // A report belongs to the review that produced it.
    if (typeof source?.['reviewedHead'] === 'string') delete merged['reportPath']
    Object.assign(merged, source)
  }
  return merged
}

interface OutputSource {
  readonly id: string
  readonly outputs: Readonly<Record<string, unknown>>
  /** A replayed boundary: ordered after every earlier source. */
  readonly ordered?: boolean
}

/**
 * Outputs of several sources. A later source overrides an earlier one it is ordered after
 * (`needs`). Same-named arrays from sources not ordered against each other are concatenated, each
 * item's `id` prefixed by its source id.
 */
function mergeSources(
  base: Readonly<Record<string, unknown>>,
  sources: readonly OutputSource[],
  orderedBefore: (earlier: string, later: OutputSource) => boolean,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base }
  const live: Record<string, { id: string; value: readonly unknown[] }[]> = {}
  for (const source of sources) {
    // A report belongs to the review that produced it.
    if (typeof source.outputs['reviewedHead'] === 'string') delete merged['reportPath']
    for (const [key, value] of Object.entries(source.outputs)) {
      if (!Array.isArray(value)) {
        merged[key] = value
        delete live[key]
        continue
      }
      const unordered = (live[key] ?? []).filter(entry => !orderedBefore(entry.id, source))
      const group = [...unordered, { id: source.id, value }]
      live[key] = group
      merged[key] =
        group.length === 1
          ? value
          : group.flatMap(entry =>
              entry.value.map(item =>
                typeof item === 'object' && item !== null && 'id' in item
                  ? { ...item, id: `${entry.id}/${String(item.id)}` }
                  : item,
              ),
            )
    }
  }
  return merged
}

/** Earlier outputs, with fresh replay inputs at the boundary where they take effect. */
function inputsBefore(
  step: Step,
  steps: readonly Step[],
  state: RunStateFile,
): Record<string, unknown> {
  const ancestors = ancestorsOf(step, steps)
  const sources: OutputSource[] = steps
    .filter(one => ancestors.has(one.id))
    .map(one => ({ id: one.id, outputs: state.steps[one.id]?.outputs ?? {} }))
  const replayAt = steps.findIndex(one => one.id === state.replay?.from)
  const stepAt = steps.findIndex(one => one.id === step.id)
  if (state.replay !== undefined && replayAt >= 0 && replayAt <= stepAt) {
    const at = sources.findIndex(source => steps.findIndex(one => one.id === source.id) >= replayAt)
    const position = at < 0 ? sources.length : at
    sources.splice(position, 0, {
      id: state.replay.from,
      outputs: state.replay.inputs ?? {},
      ordered: true,
    })
  }
  const ancestorsOfSource = (id: string) => {
    const one = steps.find(item => item.id === id)
    return one === undefined ? new Set<string>() : ancestorsOf(one, steps)
  }
  return mergeSources(
    { card: state.card },
    sources,
    (earlier, later) => later.ordered === true || ancestorsOfSource(later.id).has(earlier),
  )
}

type Halt = 'failed' | 'parked'

const HALTED: Partial<Record<StepState, Halt>> = {
  failed: 'failed',
  blocked: 'parked',
  'needs-decision': 'parked',
  exhausted: 'parked',
}

/** A rule declared under `escalate` for the recorded outcome. */
export const explicitEscalation = (
  step: Step,
  status: StepState | undefined,
): EscalationRule | undefined =>
  status === 'failed' ||
  status === 'blocked' ||
  status === 'needs-decision' ||
  status === 'exhausted'
    ? step.escalate?.[status]
    : undefined

/** An outcome that lets execution move past this top-level step. */
export function stepSettled(step: Step, status: StepState | undefined): boolean {
  const action = escalationAction(explicitEscalation(step, status))
  return (
    status === 'ok' ||
    status === 'skipped' ||
    (action ?? (status === 'failed' ? step['on-failed'] : undefined)) === 'continue'
  )
}

const retryContinuedFailure = (step: Step, status: StepState | undefined): boolean =>
  status === 'failed' && stepSettled(step, status)

function haltFor(step: Step, status: StepState | undefined, reason?: string): Halt | undefined {
  return status === 'exhausted' && reason !== 'loop-condition' && untilOnMax(step) === 'fail'
    ? 'failed'
    : HALTED[status ?? 'pending']
}

/** Without a rule, a failed child remains part of normal loop convergence. */
const childSettled = (child: Step, status: StepState | undefined): boolean =>
  stepSettled(child, status) || (status === 'failed' && child.escalate?.failed === undefined)

/** The state of a run with nothing left to launch: the last step decides. */
const finalState = (state: RunStateFile, steps: readonly Step[]): 'failed' | 'done' | 'parked' => {
  if (processPause(state) !== undefined) return 'parked'
  return state.steps[steps[steps.length - 1]?.id ?? '']?.state === 'failed' ? 'failed' : 'done'
}

const pick = (produced: Record<string, unknown>, kind: KindName): Record<string, unknown> => {
  const declared = fieldsOf(kindOf(kind).inputs)
  return Object.fromEntries(
    Object.entries(produced).filter(([name, value]) =>
      declared.length > 0 ? declared.includes(name) : typeof value !== 'object',
    ),
  )
}

/** The number of this launch of `id`. */
const launches = (state: RunStateFile, id: string): number => (state.steps[id]?.executions ?? 0) + 1

/** The loop child that is next, with its id. */
function loopChild(
  state: RunStateFile,
  step: Step,
): { child: Step & { kind: KindName }; id: string } {
  const child = step.steps?.find(
    one => !childSettled(one, state.steps[`${step.id}/${one.id}`]?.state),
  )
  if (child === undefined) throw new Error(`run-state-unreadable: loop ${step.id} has no next step`)
  if (child.kind === 'loop') throw new Error('nested loop is not launchable')
  return { child: child as Step & { kind: KindName }, id: `${step.id}/${child.id}` }
}

/** The approval awaiting an answer at the run's current position. */
export function stoppedApproval(workflow: Workflow, state: RunStateFile): string | undefined {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  if (step === undefined) return undefined
  if (step.kind === 'loop' && state.steps[step.id]?.state !== 'running') return undefined
  const { child, id } = step.kind === 'loop' ? loopChild(state, step) : { child: step, id: step.id }
  const status: string | undefined = state.steps[id]?.state
  return child.kind === 'approval' && (status === 'needs-decision' || status === 'needs-human')
    ? id
    : undefined
}

function pausesForProcess(reason: unknown): boolean {
  return reason === ENGINE_CREDITS_EXHAUSTED || reason === LOOP_CONDITION_FAULT
}

function processPause(state: RunStateFile) {
  return Object.values(state.steps).find(step => pausesForProcess(step.reason))
}

function haltAt(state: RunStateFile, step: Step, approval?: string): Halt | undefined {
  if (processPause(state) !== undefined) return 'parked'
  const halted =
    step.id === approval
      ? undefined
      : haltFor(step, state.steps[step.id]?.state, state.steps[step.id]?.reason)
  if (halted !== undefined || step.kind !== 'loop') return halted
  const { child, id } = loopChild(state, step)
  return id === approval ? undefined : haltFor(child, state.steps[id]?.state)
}

/** Observe the frozen workflow without reserving a step or writing the checkpoint. */
export function checkpointCanResume(workflow: Workflow, state: RunStateFile): boolean {
  const step = workflow.steps.find(one => !stepSettled(one, state.steps[one.id]?.state))
  return step !== undefined && haltAt(state, step) === undefined
}

const gatesOf = (step: Step) => (step.gates ? { gates: step.gates } : {})

const agentOptionsOf = (step: Step) => ({
  ...(step.args !== undefined && { args: step.args }),
  ...(step['timeout-minutes'] !== undefined && { timeoutMinutes: step['timeout-minutes'] }),
  ...(step.retries !== undefined && { retries: step.retries }),
  ...(step.context !== undefined && { context: step.context }),
  ...(step.prompt !== undefined && { prompt: step.prompt }),
  ...(step['prompt-at'] !== undefined && { promptAt: step['prompt-at'] }),
})

const creditAwareBudget = (fault: Diagnosis, budget: number) =>
  isCreditExhausted(fault) ? 0 : budget

function retryReturn(run: RunDirectory, state: RunStateFile, step: StepLaunch) {
  const route = frozenWorkflow(run).steps.find(item => item.id === step.id)?.return
  if (!route) return { limited: false, charge: {} }
  return {
    limited: (state.returns?.[step.id] ?? 0) >= route.max,
    charge: chargeReturn(run, state, step.id),
  }
}

function retryFix(state: RunStateFile, step: StepLaunch) {
  const parent = step.id.split('/')[0]
  const loop = state.loops?.[parent ?? '']
  if (step.kind !== 'fix' || !parent || !loop?.validationReturn)
    return { limited: false, charge: {} }
  return {
    limited: (loop.fixLaunches ?? 0) >= loop.max - 1,
    charge: chargeFix(state, step.kind, { id: parent }),
  }
}

function faultAttempts(
  previous: StepRecord,
  step: StepLaunch,
  diagnosis: Diagnosis,
  origin?: FaultAttempt['origin'],
) {
  return [
    ...(previous.attempts ?? []),
    {
      ...diagnosis,
      attempt: step.attempt,
      origin,
      ...(step.round !== undefined && { round: step.round }),
    },
  ]
}

function retryBudget(
  limited: boolean,
  diagnosis: Diagnosis,
  previous: StepRecord,
  step: StepLaunch,
) {
  return limited ? 0 : creditAwareBudget(diagnosis, previous.remainingRetries ?? step.retries ?? 0)
}

/** Keep process faults before moving on to the next launch or settling the step. */
export async function recordFault(
  run: RunDirectory,
  step: StepLaunch,
  diagnosis: Diagnosis,
  origin?: FaultAttempt['origin'],
): Promise<StepLaunch | undefined> {
  const state = requireState(run)
  const previous = state.steps[step.id]
  if (previous?.state !== 'running' || previous.executions !== step.attempt)
    throw new Error(`cannot record a fault for inactive step ${step.id}`)
  const attempt = step.attempt
  const attempts = faultAttempts(previous, step, diagnosis, origin)
  const route = retryReturn(run, state, step)
  const fix = retryFix(state, step)
  const remaining = retryBudget(route.limited || fix.limited, diagnosis, previous, step)
  const executions = remaining > 0 ? attempt + 1 : attempt
  const remainingRetries = Math.max(remaining - 1, 0)
  await writeState(run, {
    ...state,
    ...(remaining > 0 ? { ...route.charge, ...fix.charge } : {}),
    steps: { ...state.steps, [step.id]: { ...previous, executions, attempts, remainingRetries } },
  })
  return remaining > 0 ? { ...step, attempt: executions } : undefined
}

export function faultsOf(run: RunDirectory): StepFaults[] {
  return Object.entries(requireState(run).steps).flatMap(([step, { attempts }]) =>
    attempts === undefined ? [] : [{ step, attempts }],
  )
}

const pendingOf = (saved?: Pick<StepRecord, 'pendingSuccess'>) =>
  saved?.pendingSuccess === undefined ? {} : { pendingSuccess: saved.pendingSuccess }

const interruptedOf = (saved?: StepRecord) =>
  saved?.state === 'running' || saved?.interrupted === true ? { interrupted: true as const } : {}

const fallbackOf = (saved?: Pick<StepRecord, 'contextFallback'>) =>
  saved?.contextFallback === undefined ? {} : { contextFallback: saved.contextFallback }

const retryBoardStatusOf = (saved?: Pick<StepRecord, 'retryBoardStatus'>) =>
  saved?.retryBoardStatus === undefined ? {} : { retryBoardStatus: saved.retryBoardStatus }

const awaitingTransition = (saved?: StepRecord) =>
  saved?.pendingSuccess !== undefined || saved?.retryBoardStatus !== undefined

const boardStatesOf = (step: Step) => {
  const confirmState = cardStateToConfirm(step)
  const transition = cardStateOf(step)
  return {
    ...(step.kind === 'implement' &&
      transition?.when === 'start' && {
        startState: transition.state,
      }),
    ...(confirmState !== undefined && { confirmState }),
  }
}

const replayAttemptOf = (state: RunStateFile): number | undefined => {
  if (!state.replay) return undefined
  const from = state.replay.from
  return (
    state.steps[from]?.executions ??
    Object.entries(state.steps).find(([id]) => id.startsWith(`${from}/`))?.[1].executions
  )
}

const replayLaunch = (state: RunStateFile) => {
  const replayAttempt = replayAttemptOf(state)
  return replayAttempt === undefined ? {} : { replayAttempt }
}

type ReadCardFacts = (filter: Filter) => Promise<CardFacts>
type LaunchCheck = (launch: StepLaunch) => Promise<string | undefined>
type LaunchControl = {
  check?: LaunchCheck | undefined
  approval?: string | undefined
  /** Steps this process launched and has not yet recorded: never returned again by `next`. */
  inFlight?: Iterable<string> | undefined
}
type LaunchContext = LaunchControl & { state: RunStateFile }
const launchControl = (value: LaunchCheck | LaunchControl | undefined): LaunchControl =>
  typeof value === 'function' ? { check: value } : (value ?? {})

interface NextLaunch {
  readonly ready: readonly StepLaunch[]
  readonly run: RunState
  readonly held?: SkippedStep & { readonly summary: string }
}

function chargeReturn(run: RunDirectory, state: RunStateFile, id: string, loop?: { id: string }) {
  if (
    loop !== undefined ||
    frozenWorkflow(run).steps.find(step => step.id === id)?.return === undefined
  )
    return {}
  return { returns: { ...state.returns, [id]: (state.returns?.[id] ?? 0) + 1 } }
}

function chargeFix(state: RunStateFile, kind: string, loop?: { id: string }) {
  if (loop === undefined || kind !== 'fix' || !state.loops?.[loop.id]?.validationReturn) return {}
  return {
    loops: {
      ...state.loops,
      [loop.id]: {
        ...state.loops[loop.id]!,
        fixLaunches: (state.loops[loop.id]?.fixLaunches ?? 0) + 1,
      },
    },
  }
}

const supervisorPromptOf = (saved?: StepRecord) =>
  saved?.supervisorPrompt ? { supervisorPrompt: saved.supervisorPrompt } : {}

const withSupervisorPrompt = (candidate: StepLaunch, saved?: StepRecord): StepLaunch =>
  saved?.supervisorPrompt
    ? {
        ...candidate,
        prompt: [candidate.prompt, saved.supervisorPrompt].filter(Boolean).join('\n\n'),
      }
    : candidate

async function reserveLaunch(
  run: RunDirectory,
  { state, check }: LaunchContext,
  candidate: StepLaunch,
  loop?: { id: string; round: number },
): Promise<NextLaunch> {
  const { id, kind, attempt, round } = candidate
  const saved = state.steps[id]
  const launch = withSupervisorPrompt({ ...candidate, ...interruptedOf(saved) }, saved)
  const fault = exhaustedFault(saved, launch.retries)
  if (fault !== undefined)
    return { ready: [{ ...launch, attempt: fault.attempt, exhaustedFault: fault }], run: 'running' }
  const summary = await check?.(launch)
  if (summary !== undefined) return { ready: [], run: 'running', held: { id, kind, summary } }
  const remainingRetries = saved?.remainingRetries ?? launch.retries
  await writeState(run, {
    ...state,
    ...chargeReturn(run, state, id, loop),
    ...chargeFix(state, kind, loop),
    steps: {
      ...state.steps,
      ...(loop !== undefined && { [loop.id]: { state: 'running' as const, round: loop.round } }),
      [id]: {
        state: 'running',
        ...executionHistory(saved),
        executions: attempt,
        ...(remainingRetries !== undefined && { remainingRetries }),
        ...(round !== undefined && { round }),
        ...pendingOf(launch),
        ...retryBoardStatusOf(launch),
        ...stagedExecutionOf(state.steps[id]),
        ...fallbackOf(saved),
        ...supervisorPromptOf(saved),
      },
    },
  })
  run.emit?.({ event: 'step-start', step: id })
  return { ready: [launch], run: 'running' }
}

async function exhaustedFixLaunch(
  run: RunDirectory,
  state: RunStateFile,
  step: Step,
  child: Step,
): Promise<NextLaunch | undefined> {
  const loop = state.loops?.[step.id]
  if (child.kind !== 'fix' || !loop?.validationReturn || (loop.fixLaunches ?? 0) < loop.max - 1)
    return undefined
  const progress = exhaustLoop(
    { state, outer: step, outputs: state.latest ?? {} },
    { steps: { ...state.steps }, loops: state.loops },
    loop,
    false,
  )
  await writeState(run, {
    ...state,
    steps: progress.steps,
    ...(progress.loops && { loops: progress.loops }),
  })
  observeExhaustion(run, progress)
  return { ready: [], run: haltFor(step, 'exhausted', 'loop-max') ?? 'parked' }
}

/** Launches the next loop child if its launch check passes. */
async function nextInLoop(
  run: RunDirectory,
  context: LaunchContext,
  workflow: Workflow,
  step: Step,
): Promise<NextLaunch> {
  const { state } = context
  const { child, id } = loopChild(state, step)
  const exhausted = await exhaustedFixLaunch(run, state, step, child)
  if (exhausted !== undefined) return exhausted
  const attempt = launches(state, id)
  const round = state.loops?.[step.id]?.round ?? 1
  const saved = state.steps[id]
  const pending = { ...pendingOf(saved), ...retryBoardStatusOf(saved) }
  const assignment = assignmentOf(workflow, { ...child, id }, run)

  const launch: StepLaunch = {
    id,
    kind: child.kind,
    uses: child.skill ?? kindOf(child.kind).defaultSkill ?? '',
    interactive: interactiveOf(child),
    with: child.with ?? {},
    ...gatesOf(child),
    ...agentOptionsOf(child),
    ...boardStatesOf(child),
    ...pending,
    ...assignment,
    ...linearContext(
      run,
      child,
      () =>
        loopPredecessor(state, step, child) ??
        (round === 1 ? linearPredecessor(workflow, state, step) : undefined),
    ),
    inputs: pick(mergeOutputs(inputsBefore(step, workflow.steps, state), state.latest), child.kind),
    attempt,
    round,
    ...replayLaunch(state),
  }
  return reserveLaunch(run, context, launch, { id: step.id, round })
}

/**
 * The steps to launch now and the state of the run. Linear: at most one step is ready, and it is
 * written `running` before it is returned, so an interrupted launch is visible on disk. A launch
 * check that returns a reason leaves the step untouched and resumable.
 */
export async function next(
  run: RunDirectory,
  card?: ReadCardFacts,
  skipped: SkippedStep[] = [],
  control?: LaunchCheck | LaunchControl,
): Promise<
  NextLaunch & {
    readonly skipped?: readonly SkippedStep[]
    /** The condition needs an unavailable fact. The stored step remains unchanged. */
    readonly blocked?: SkippedStep & { readonly detail: string }
  }
> {
  const state = await migrateStateStatuses(run, requireState(run))
  const workflow = frozenWorkflow(run)
  const { steps } = workflow
  const { check, approval, inFlight: flying = [] } = launchControl(control)
  const inFlight = new Set([...flying].map(id => topLevelId(id, steps)))
  if (approval !== undefined && stoppedApproval(workflow, state) !== approval)
    throw new Error('The workflow must be parked at the approval step shown in the session')
  const pending = steps.filter(one => !stepSettled(one, state.steps[one.id]?.state))
  const closed = closedRun({ state, steps, pending, inFlight, approval })
  if (closed !== undefined) return { ...closed, ...seen(skipped) }
  const step = pending.find(one => !inFlight.has(one.id) && dependenciesSettled(one, steps, state))
  if (step === undefined) return { ready: [], run: 'running', ...seen(skipped) }
  const context = { run, card, state, workflow, check, approval, inFlight, pending, skipped }
  return launchStep(context, step)
}

interface StepContext {
  readonly run: RunDirectory
  readonly card: ReadCardFacts | undefined
  readonly state: RunStateFile
  readonly workflow: Workflow
  readonly check: LaunchCheck | undefined
  readonly approval: string | undefined
  readonly inFlight: ReadonlySet<string>
  readonly pending: readonly Step[]
  readonly skipped: readonly SkippedStep[]
}

/** Launch the ready step, or pass it over or stop the run on what its `when` and returns say. */
async function launchStep(context: StepContext, step: Step): ReturnType<typeof next> {
  const { run, card, state, workflow, check, approval, inFlight, pending, skipped } = context
  const condition = await checkWhen(run, { state, workflow }, step, card)
  if (condition?.error !== undefined)
    return {
      ready: [],
      run: 'failed',
      blocked: { ...condition.step, detail: condition.error },
      ...seen([...skipped]),
    }
  if (condition !== undefined)
    return next(run, card, [...skipped, condition.step], { check, approval, inFlight })
  const exhausted = await stopExhaustedReturn(run, state, step)
  if (exhausted !== undefined) return { ready: [], run: exhausted, ...seen([...skipped]) }
  const launched = await launchNext(run, { state, check, approval }, workflow, step)
  if (launched.ready.length === 0) return { ...launched, ...seen([...skipped]) }
  const siblings = await withSiblings(run, card, launched, {
    check,
    approval,
    state,
    steps: workflow.steps,
    pending,
    inFlight,
  })
  return { ...siblings, ...seen([...skipped, ...(siblings.skipped ?? [])]) }
}

/** The run's outcome while no step may launch: finished, or stopped by a settled step. */
function closedRun({
  state,
  steps,
  pending,
  inFlight,
  approval,
}: {
  readonly state: RunStateFile
  readonly steps: readonly Step[]
  readonly pending: readonly Step[]
  readonly inFlight: ReadonlySet<string>
  readonly approval: string | undefined
}): NextLaunch | undefined {
  if (pending.length === 0) return { ready: [], run: finalState(state, steps) }
  // Only a step whose needs have settled can stop the run: the steps behind it have not started.
  const halted = haltedRun(
    state,
    pending.filter(one => dependenciesSettled(one, steps, state)),
    approval,
  )
  if (halted === undefined) return undefined
  return { ready: [], run: inFlight.size > 0 ? 'running' : halted }
}

interface SiblingContext {
  readonly check: LaunchCheck | undefined
  readonly approval: string | undefined
  readonly state: RunStateFile
  readonly steps: readonly Step[]
  readonly pending: readonly Step[]
  readonly inFlight: ReadonlySet<string>
}

/** Another step ready now launches with this one, on the same state: a launch settles nothing. */
async function withSiblings(
  run: RunDirectory,
  card: ReadCardFacts | undefined,
  launched: NextLaunch,
  context: SiblingContext,
): Promise<NextLaunch & { readonly skipped?: readonly SkippedStep[] }> {
  const { check, approval, state, steps, pending, inFlight } = context
  // A loop child launches under its loop: in-flight is tracked by top-level step.
  const launching = [...inFlight, ...launched.ready.map(launch => topLevelId(launch.id, steps))]
  const anotherReady = pending.some(
    one => !launching.includes(one.id) && dependenciesSettled(one, steps, state),
  )
  if (!anotherReady) return launched
  const siblings = await next(run, card, [], { check, approval, inFlight: launching })
  return {
    ...launched,
    ready: [...launched.ready, ...siblings.ready],
    run: siblings.ready.length > 0 ? 'running' : launched.run,
    ...(siblings.skipped !== undefined && { skipped: siblings.skipped }),
    ...(siblings.blocked !== undefined && { blocked: siblings.blocked }),
  }
}

function launchNext(
  run: RunDirectory,
  context: Parameters<typeof nextInLoop>[1],
  workflow: Workflow,
  step: Step,
) {
  return step.kind === 'loop'
    ? nextInLoop(run, context, workflow, step)
    : reserveLaunch(run, context, plainLaunch(context.state, workflow, step, run))
}

async function stopExhaustedReturn(
  run: RunDirectory,
  state: RunStateFile,
  step: Step,
): Promise<'failed' | 'parked' | undefined> {
  const route = step.return
  if (route === undefined) return undefined
  const noProgress = state.unchangedReturns?.[step.id] === true
  if (!noProgress && (state.returns?.[step.id] ?? 0) < route.max) return undefined
  const outcome = route['on-max'] === 'fail' ? 'failed' : 'blocked'
  const detail = noProgress
    ? { reason: 'return-unchanged', summary: `return ${step.id} made no progress` }
    : { reason: 'return-max', summary: `return ${step.id} reached ${route.max} attempts` }
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      [step.id]: {
        ...state.steps[step.id],
        state: outcome,
        ...detail,
      },
    },
  })
  return outcome === 'blocked' ? 'parked' : 'failed'
}

/** The top-level step a launch belongs to: a loop child launches as `<loop>/<child>`. */
const topLevelId = (id: string, steps: readonly Step[]): string =>
  steps.find(step => step.kind === 'loop' && id.startsWith(`${step.id}/`))?.id ?? id

const dependenciesSettled = (step: Step, steps: readonly Step[], state: RunStateFile): boolean =>
  dependenciesOf(step, steps).every(id => {
    const one = steps.find(item => item.id === id)
    return one === undefined || stepSettled(one, state.steps[id]?.state)
  })

/** The halt of a run whose pending steps stopped: `failed` outranks `parked`. */
function haltedRun(
  state: RunStateFile,
  pending: readonly Step[],
  approval?: string,
): Halt | undefined {
  const halts = pending.map(one => haltAt(state, one, approval))
  if (halts.includes('failed')) return 'failed'
  return halts.includes('parked') ? 'parked' : undefined
}

const seen = (skipped: SkippedStep[]) => (skipped.length > 0 ? { skipped } : {})

/** A step the run passed over because its `when` did not match. */
export interface SkippedStep {
  readonly id: string
  readonly kind: KindName
}

/** Missing ordinary outputs match, but status conditions require a recorded outcome. */
function outputMismatch(
  output: string,
  is: readonly unknown[] | undefined,
  state: RunStateFile,
): string | undefined {
  const [stepId, name] = output.split('.') as [string, string]
  const producer = state.steps[stepId]
  const status = producer?.state
  if (name === 'status' && [undefined, 'pending', 'running', 'skipped'].includes(status))
    return `${output} has no outcome`
  const value = name === 'status' ? status : producer?.outputs?.[name]
  return value === undefined || is?.includes(value)
    ? undefined
    : `${output} is ${JSON.stringify(value)}`
}

/** The mismatch or unavailable fact preventing `when` from matching. */
async function whenFailure(
  when: When | undefined,
  state: RunStateFile,
  card: ReadCardFacts | undefined,
  tier: string | undefined,
): Promise<{ reason: string; unavailable?: true } | undefined> {
  if (when === undefined) return undefined
  const { output, is, ...filter } = when
  const outputReason = output === undefined ? undefined : outputMismatch(output, is, state)
  if (Object.keys(filter).length > 0 && card !== undefined) {
    const facts = await card(filter)
    if (
      facts.statusError !== undefined &&
      effectiveSelection(undefined, undefined, filter).needsStatus(facts)
    )
      return outputReason === undefined
        ? { reason: facts.statusError, unavailable: true }
        : { reason: outputReason }
    if (!matches(filter, withPrRisk(facts, tier)))
      return { reason: `card does not match ${JSON.stringify(filter)}` }
  }
  return outputReason === undefined ? undefined : { reason: outputReason }
}

function withPrRisk(facts: CardFacts, tier: string | undefined): CardFacts {
  const family = facts.riskTagFamily === undefined ? 'risk' : facts.riskTagFamily
  if (tier === undefined || family === null) return facts
  const prefix = `${family}:`
  return {
    ...facts,
    labels: [...facts.labels.filter(label => !label.startsWith(prefix)), prefix + tier],
  }
}

function riskTierFor(state: RunStateFile, workflow: Workflow, step: Step) {
  const risk = state.prRisk
  if (!risk) return undefined
  const inputs = workflowInputs(state, workflow, step)
  return risk.pr === inputs['pr'] && risk.head === inputs['head'] ? risk.tier : undefined
}

function workflowInputs(state: RunStateFile, workflow: Workflow, step: Step) {
  const inputs = inputsBefore(step, workflow.steps, state)
  return step.kind === 'loop' ? mergeOutputs(inputs, state.latest) : inputs
}

/** Persists a known mismatch. An unavailable fact leaves the step eligible for retry. */
async function checkWhen(
  run: RunDirectory,
  { state, workflow }: { state: RunStateFile; workflow: Workflow },
  step: Step,
  card: ReadCardFacts | undefined,
): Promise<{ step: SkippedStep; error?: string } | undefined> {
  const inLoop = step.kind === 'loop'
  const child = inLoop ? loopChild(state, step).child : undefined
  const target = child ?? step
  const id = inLoop ? `${step.id}/${target.id}` : step.id
  const saved = state.steps[id]
  if (awaitingTransition(saved) || exhaustedFault(saved, target.retries)) return undefined
  const failure = await whenFailure(target.when, state, card, riskTierFor(state, workflow, step))
  if (failure === undefined) return undefined
  const checked = { id, kind: target.kind as KindName }
  if (failure.unavailable) return { step: checked, error: failure.reason }
  const entry: StepRecord = {
    state: 'skipped',
    ...executionHistory(state.steps[id]),
    summary: 'skipped: when did not match',
    reason: failure.reason,
  }
  const recorded = { ...state.steps, [id]: entry }
  const progress: Progress = inLoop
    ? await advanceLoop(
        { state, outer: step, child: target, status: 'ok', outputs: {} },
        recorded,
        run.evaluateUntil,
      )
    : { steps: recorded, loops: state.loops }
  await saveCheckedProgress(run, state, progress)
  return { step: checked }
}

async function saveCheckedProgress(run: RunDirectory, state: RunStateFile, progress: Progress) {
  await saveWithSupervisedExhaustion(run, state, progress, () =>
    writeState(run, {
      ...state,
      steps: progress.steps,
      ...(progress.loops !== undefined && { loops: progress.loops }),
    }),
  )
  observeExhaustion(run, progress)
}

const assignmentOf = (workflow: Workflow, step: Step, run?: RunDirectory) => {
  const configuration =
    run === undefined ? undefined : parsedFrozenConfiguration(run)?.configuration
  const assignment = assignmentFor(workflow, step, configuration)
  return assignment === undefined ? {} : { assignment }
}

type ContextSource = StepExecutionIdentity & Pick<Step, 'id' | 'kind'> & { round?: number }

function loopPredecessor(
  state: RunStateFile,
  step: Step,
  before?: Step,
): ContextSource | undefined {
  const loop = state.loops?.[step.id]
  if (loop === undefined) return undefined
  const children = step.steps ?? []
  const last = loop.lastChild
  if (last !== undefined) {
    const child = children.find(one => one.id === last.id)
    if (child !== undefined) return { ...last, id: `${step.id}/${child.id}`, kind: child.kind }
  }

  // Older runs may only have the results of children completed in the current round.
  const earlier = before === undefined ? children : children.slice(0, children.indexOf(before))
  const completed = [...earlier].reverse().find(({ id }) => {
    const saved = state.steps[`${step.id}/${id}`]
    return saved?.round === loop.round && saved.outputs !== undefined
  })
  if (completed === undefined) return undefined
  const id = `${step.id}/${completed.id}`
  return { id, kind: completed.kind, round: loop.round, ...executionOf(state.steps[id]!) }
}

function linearPredecessor(
  workflow: Workflow,
  state: RunStateFile,
  step: Step,
): ContextSource | undefined {
  const earlier = workflow.steps.slice(0, workflow.steps.indexOf(step)).reverse()
  for (const predecessor of earlier) {
    const { id, kind } = predecessor
    const saved = state.steps[id]
    if (saved?.outputs === undefined) continue
    if (kind !== 'loop') return { id, kind, ...executionOf(saved) }
    const child = loopPredecessor(state, predecessor)
    if (child !== undefined || (loopRound(state, predecessor) ?? 1) > 1) return child
  }
  return undefined
}

function linearContext(run: RunDirectory, step: Step, source: () => ContextSource | undefined) {
  if (step.kind === 'loop' || (step.context ?? kindOf(step.kind).defaultContext) === 'fresh')
    return {}
  const predecessor = source()
  if (predecessor === undefined) return {}
  const previousAgent =
    step.context === 'resume' &&
    predecessor.kind !== 'loop' &&
    kindOf(predecessor.kind).host !== true
      ? { previousAgent: executionOf(predecessor) }
      : {}
  const path = join(resultDir(run, predecessor.id, predecessor.round), 'handoff.md')
  if (!run.files.existsSync(path)) return previousAgent
  const handoff = run.files.readFileSync(path)
  return { ...previousAgent, ...(handoff.trim() !== '' && { handoff }) }
}

function fanoutOf(state: RunStateFile, workflow: Workflow, step: Step): Pick<StepLaunch, 'each'> {
  if (step.each !== 'cards' || state.fanoutChild === step.id) return {}
  const group = step['each-group']
  return {
    each: {
      cards: (inputsBefore(step, workflow.steps, state)['cards'] as string[] | undefined) ?? [],
      ...(group && {
        steps: workflow.steps
          .filter(candidate => candidate.id.startsWith(`${group}/`))
          .map(candidate => candidate.id),
      }),
    },
  }
}

function plainLaunch(
  state: RunStateFile,
  workflow: Workflow,
  step: Step,
  run?: RunDirectory,
): StepLaunch {
  if (step.kind === 'loop') throw new Error('loop is not directly launchable')
  const attempt = launches(state, step.id)
  const replayAttempt = replayAttemptOf(state)
  const saved = state.steps[step.id]
  const kind = kindOf(step.kind)
  return {
    id: step.id,
    kind: step.kind,
    ...fanoutOf(state, workflow, step),
    uses: step.skill ?? kind.defaultSkill ?? '',
    interactive: interactiveOf(step),
    with: step.with ?? {},
    ...gatesOf(step),
    ...agentOptionsOf(step),
    ...boardStatesOf(step),
    ...pendingOf(saved),
    ...retryBoardStatusOf(saved),
    ...assignmentOf(workflow, step, run),
    ...(run !== undefined &&
      linearContext(run, step, () => linearPredecessor(workflow, state, step))),
    inputs: pick(inputsBefore(step, workflow.steps, state), step.kind),
    attempt,
    ...(replayAttempt !== undefined && { replayAttempt }),
  }
}

/** The previously started, final merge can finish closure without reopening prior steps or their conditions. */
export function pendingMergeClosure(
  workflow: Workflow,
  state: RunStateFile,
): StepLaunch | undefined {
  const steps = workflow.steps
  const merge = steps.at(-1)
  if (
    merge?.kind !== 'merge' ||
    !['failed', 'running'].includes(state.steps[merge.id]?.state ?? '')
  )
    return undefined
  if (!steps.slice(0, -1).every(step => stepSettled(step, state.steps[step.id]?.state)))
    return undefined
  return plainLaunch(state, workflow, merge)
}

interface Advance {
  readonly state: RunStateFile
  readonly outer: Step
  readonly child: Step
  readonly status: StepStatus
  readonly outputs: Record<string, unknown>
}
interface Progress {
  steps: Record<string, StepRecord>
  loops: RunStateFile['loops']
  exhaustion?: Extract<EngineOutcome, { status: 'exhausted' }>
}

function observeExhaustion(run: RunDirectory, { exhaustion }: Progress): void {
  if (exhaustion !== undefined) run.observeOutcome?.(exhaustion)
}

function killedBySupervisor(entry: StepRecord): StepRecord {
  return { ...entry, state: 'failed', reason: 'supervisor-kill' }
}

function isSupervisorKill(directive: unknown) {
  return (
    !!directive && typeof directive === 'object' && 'do' in directive && directive.do === 'kill'
  )
}

async function saveWithSupervisedExhaustion(
  run: RunDirectory,
  state: RunStateFile,
  progress: Progress,
  persist: () => Promise<void>,
) {
  await persist()
  const { exhaustion } = progress
  if (!exhaustion) return
  const { id, reason, summary } = exhaustion
  const directive = await superviseOutcome(run, { ...state, steps: progress.steps }, id, {
    result: { status: 'blocked', reason, summary },
    trigger: 'exhausted',
  })
  if (!isSupervisorKill(directive)) return
  progress.steps[id] = killedBySupervisor(progress.steps[id]!)
  delete progress.exhaustion
  const committed = requireState(run)
  await writeState(run, { ...committed, steps: progress.steps })
}

function exhaustLoop(
  { state, outer, outputs }: Pick<Advance, 'state' | 'outer' | 'outputs'>,
  { steps, loops }: Progress,
  loop: NonNullable<RunStateFile['loops']>[string],
  condition: boolean,
): Progress {
  const outerId = outer.id
  const reason = condition ? 'loop-condition' : 'loop-max'
  const summary = condition
    ? `loop ${outerId} matched an escalation condition`
    : `loop ${outerId} reached ${loop.max} rounds`
  const rule = explicitEscalation(outer, 'exhausted')
  return {
    steps: {
      ...steps,
      [outerId]: {
        state: 'exhausted',
        round: loop.round,
        outputs: mergeOutputs(loop.untilResult, state.latest, outputs),
        reason,
        summary,
      },
    },
    loops: { ...loops, [outerId]: { ...loop, exhausted: true } },
    exhaustion: {
      id: outerId,
      status: 'exhausted',
      round: loop.round,
      reason,
      summary,
      ...(rule !== undefined && { rule }),
    },
  }
}

/** The round is over and the loop goes on: max stops it, otherwise the children run again. */
function closeRound(
  { state, outer, outputs }: Advance,
  { steps, loops }: Progress,
  condition = false,
): Progress {
  const outerId = outer.id
  const loop = loops?.[outerId]
  if (loop === undefined) throw new Error(`run-state-unreadable: loop ${outerId} has no round`)
  if (condition || loop.round >= loop.max)
    return exhaustLoop({ state, outer, outputs }, { steps, loops }, loop, condition)

  return {
    steps: {
      ...steps,
      ...Object.fromEntries(
        (outer.steps ?? []).map(child => [
          `${outerId}/${child.id}`,
          {
            state: 'pending' as const,
            executions: 0,
            ...executionHistory(steps[`${outerId}/${child.id}`]),
          },
        ]),
      ),
    },
    loops: { ...loops, [outerId]: { ...loop, round: loop.round + 1 } },
  }
}

function withLoopResult(
  { state, outer, child, outputs }: Advance,
  saved: StepRecord | undefined,
  settled: boolean,
): RunStateFile['loops'] {
  const loop = state.loops?.[outer.id]
  if (loop === undefined) return state.loops
  return {
    ...state.loops,
    [outer.id]: {
      ...loop,
      ...(child.id === untilStep(outer) && { untilResult: outputs }),
      ...(settled &&
        saved?.outputs !== undefined && {
          lastChild: { id: child.id, round: loop.round, ...executionOf(saved) },
        }),
    },
  }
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

type UntilEvaluator = (context: LoopPromptContext) => Promise<boolean>

export async function evaluateConditions(
  until: Exclude<Step['until'], string | undefined>,
  context: Omit<LoopPromptContext, 'prompt'>,
  evaluate: UntilEvaluator | undefined,
) {
  for (const clause of until.condition) {
    if ('when' in clause) {
      const { output, equals } = clause.when
      const value = output === 'status' ? context.current.status : context.current.outputs[output]
      if (value !== undefined && Object.is(value, equals)) return clause.do
    } else {
      if (evaluate === undefined)
        throw new Error('loop-condition: this host cannot evaluate prompts')
      const answer = await evaluate({ ...context, prompt: clause.prompt })
      if (typeof answer !== 'boolean')
        throw new Error('loop-condition: expected a boolean decision')
      if (answer) return clause.do
    }
  }
  return undefined
}

/** A loop child finished: the loop is done, loops back to the next round, or stops. */
async function advanceLoop(
  a: Advance,
  recorded: Record<string, StepRecord>,
  evaluate: UntilEvaluator | undefined,
): Promise<Progress> {
  const { outer, child, status } = a
  const settled = childSettled(child, recorded[`${outer.id}/${child.id}`]?.state)
  const loops = withLoopResult(a, recorded[`${outer.id}/${child.id}`], settled)
  const progress: Progress = { steps: recorded, loops }
  if (!settled) return progress
  if (child.id === untilStep(outer)) return advanceUntil(a, progress, evaluate)
  if (
    status === 'failed' &&
    recorded[`${outer.id}/${child.id}`]?.state !== 'skipped' &&
    explicitEscalation(child, status) === undefined
  )
    return closeRound(a, progress)
  return advanceChild(a, progress)
}

function advanceChild(a: Advance, progress: Progress): Progress {
  return a.outer.steps?.at(-1)?.id === a.child.id ? closeRound(a, progress) : progress
}

async function observeUntil(
  { state, status, outputs }: Advance,
  loop: NonNullable<RunStateFile['loops']>[string],
  extended: Exclude<Step['until'], string>,
  evaluate: UntilEvaluator | undefined,
) {
  const current = { round: loop.round, status, outputs }
  const history = loop.untilHistory ?? []
  const decision = extended
    ? await evaluateConditions(
        extended,
        { current, history: history.slice(loop.untilHistoryOffset), inputs: state.latest ?? {} },
        evaluate,
      )
    : status === 'ok'
      ? 'complete'
      : undefined
  return {
    decision,
    observed: {
      ...loop,
      untilResult: outputs,
      ...(extended && { untilHistory: [...history, current] }),
    },
  }
}

async function advanceUntil(
  a: Advance,
  progress: Progress,
  evaluate: UntilEvaluator | undefined,
): Promise<Progress> {
  const { state, outer, outputs } = a
  const loop = progress.loops?.[outer.id]
  if (loop === undefined) throw new Error(`run-state-unreadable: loop ${outer.id} has no round`)
  const extended = typeof outer.until === 'object' ? outer.until : undefined
  const { decision, observed } = await observeUntil(a, loop, extended, evaluate)
  progress.loops = { ...progress.loops, [outer.id]: observed }
  if (decision === 'escalate') return closeRound(a, progress, true)
  if (decision === 'complete')
    return {
      ...progress,
      steps: {
        ...progress.steps,
        [outer.id]: { state: 'ok', outputs: mergeOutputs(state.latest, outputs) },
      },
    }
  if ((extended || loop.validationReturn) && loop.round >= loop.max) return closeRound(a, progress)
  return advanceChild(a, progress)
}

/** The step `stepId` names (`id` or `loop/id`), with its loop; a loop itself is not launchable. */
function launchable(
  run: RunDirectory,
  stepId: string,
): { step: Step & { kind: KindName }; outer: Step | undefined; childId: string | undefined } {
  const steps = frozenWorkflow(run).steps
  const direct = steps.find(one => one.id === stepId)
  const outer = direct ?? steps.find(one => one.kind === 'loop' && stepId.startsWith(`${one.id}/`))
  const childId = direct || !outer ? undefined : stepId.slice(outer.id.length + 1)
  const step = childId === undefined ? outer : outer?.steps?.find(one => one.id === childId)
  if (step === undefined) throw new Error(`step-unknown: ${stepId} is not a step of ${run.dir}`)
  if (step.kind === 'loop')
    throw new Error(`step-unknown: ${stepId} is a loop, not a launchable step`)
  return { step: step as Step & { kind: KindName }, outer, childId }
}

const resultDir = (run: RunDirectory, stepId: string, round: number | undefined): string =>
  join(run.dir, 'steps', stepId, ...(round === undefined ? [] : [`round-${round}`]))

function boundedHandoff(result: StepResult): StepResult {
  const { handoff } = result
  if (handoff === undefined) return result
  const end = firstWordBeyond(handoff, MAX_HANDOFF_WORDS)
  if (end === undefined) return result
  return {
    ...result,
    handoff: `${handoff.slice(0, end).trimEnd()}\n\n*Handoff truncated after ${MAX_HANDOFF_WORDS} words.*\n`,
  }
}

/** `steps/<id>[/round-n]/result.json` and the optional handoff and raw output. */
async function writeResult(
  run: RunDirectory,
  dir: string,
  settled: StepResult,
  output: string | undefined,
): Promise<void> {
  await run.files.mkdir(dir, { recursive: true })
  if (output !== undefined) await run.files.writeFile(join(dir, 'output.log'), output)
  const path = join(dir, 'handoff.md')
  if (settled.handoff !== undefined) await writeAtomic(run.files, path, settled.handoff)
  else if (run.files.existsSync(path)) {
    if (run.files.unlink === undefined) await writeAtomic(run.files, path, '')
    else await run.files.unlink(path)
  }
  await writeAtomic(run.files, join(dir, 'result.json'), `${JSON.stringify(settled, null, 2)}\n`)
}

const loopRound = (state: RunStateFile, outer: Step | undefined): number | undefined =>
  state.loops?.[outer?.id ?? '']?.round

const stagedExecutionOf = (saved?: StepRecord): StepExecutionIdentity =>
  saved?.pendingSuccess === undefined ? {} : executionOf(saved)

/** Preserve the confirmed result before the host attempts a remote state write. */
export async function stageSuccess(
  run: RunDirectory,
  id: string,
  result: StepResult,
  execution: StepExecutionIdentity = {},
): Promise<void> {
  const state = requireState(run)
  const step = state.steps[id]
  if (step?.state !== 'running' || step.pendingSuccess !== undefined) return
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      [id]: { ...step, pendingSuccess: boundedHandoff(result), ...executionOf(execution) },
    },
  })
}

/** The `state.json` entry of a settled result. */
function recordOf(
  { status, summary, reason, detail }: StepResult,
  outputs: Record<string, unknown>,
  round: number | undefined,
  previous: StepRecord | undefined,
): StepRecord {
  return {
    state: status,
    ...(round !== undefined && { round }),
    ...executionHistory(previous),
    summary,
    ...(reason !== undefined && { reason }),
    ...(detail !== undefined && { detail }),
    outputs,
  }
}

type RecordOptions = StepExecutionIdentity & {
  readonly output?: string | undefined
  readonly prRiskTier?: string | undefined
  readonly readPrRiskTier?: ((loopCompleted: boolean) => Promise<string | undefined>) | undefined
  readonly invalidatePendingSuccess?: boolean | undefined
  readonly evaluateUntil?: UntilEvaluator
  readonly attempt?: number | undefined
  readonly recoveredDirective?: unknown
}

function retryAfter(status: StepStatus, previous?: StepRecord, invalidate?: boolean) {
  if (status === 'ok') return {}
  const retryBoardStatus =
    previous?.retryBoardStatus ??
    (invalidate ? previous?.pendingSuccess?.['boardStatus'] : undefined)
  return {
    ...(status === 'failed' && !invalidate ? pendingOf(previous) : {}),
    ...(typeof retryBoardStatus === 'string' && { retryBoardStatus }),
  }
}

const recordOptions = (value: string | RecordOptions | undefined): RecordOptions =>
  typeof value === 'string' ? { output: value } : (value ?? {})

function checkAttempt(id: string, step: StepRecord | undefined, attempt: number | undefined): void {
  if (attempt !== undefined && (step?.state !== 'running' || step.executions !== attempt))
    throw new Error(`step-not-reserved: ${id} attempt ${attempt} is no longer running`)
}

/** Keep the chosen fallback if the launch is interrupted or its process retries. */
export async function recordContextFallback(
  run: RunDirectory,
  { id, attempt }: StepLaunch,
  contextFallback: string,
): Promise<void> {
  const state = requireState(run)
  const step = state.steps[id]
  checkAttempt(id, step, attempt)
  await writeState(run, {
    ...state,
    steps: { ...state.steps, [id]: { ...step!, contextFallback } },
  })
}

function observeEscalation(
  run: RunDirectory,
  { id, round }: { id: string; round: number | undefined },
  step: Step,
  result: StepResult,
): void {
  const { status, summary, reason } = result
  const rule = explicitEscalation(step, status)
  if (status !== 'ok' && rule !== undefined)
    run.observeOutcome?.({
      id,
      status,
      rule,
      summary,
      ...(round !== undefined && { round }),
      ...(reason !== undefined && { reason }),
    })
}

function supervisorReservation(
  runId: string,
  state: RunStateFile,
  step: string,
): SupervisorEvent['run'] {
  const { executions = 1, round } = state.steps[step] ?? {}
  return {
    id: runId,
    workflow: state.workflow.name,
    card: state.card,
    step,
    attempt: executions,
    ...(round !== undefined && { round }),
  }
}

async function superviseOutcome(
  run: RunDirectory,
  state: RunStateFile,
  step: string,
  { result, trigger = result.status }: { result: StepResult; trigger?: string },
): Promise<unknown> {
  const workflow = frozenWorkflow(run)
  const proactive = await run.takeProactive?.()
  if (proactive !== undefined) return proactive
  if (!run.supervise || !workflow.supervisor?.on.includes(trigger)) return
  const path = join(run.dir, 'events.jsonl')
  const content = run.files.existsSync(path) ? run.files.readFileSync(path) : ''
  const history: unknown[] = content.trim()
    ? content
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
    : []
  const event: SupervisorEvent = {
    event: trigger,
    run: supervisorReservation(basename(run.dir), state, step),
    diagnosis: result,
    history,
  }
  await run.files.writeFile(
    path,
    `${content}${JSON.stringify({ event: event.event, run: event.run, diagnosis: event.diagnosis })}\n`,
  )
  const directive = await run.supervise(event)
  if (directive !== undefined)
    await run.files.writeFile(path, `${run.files.readFileSync(path)}${JSON.stringify(directive)}\n`)
  return directive
}

function reviewFindingCounts(
  step: Step,
  outputs: Record<string, unknown>,
  state: RunStateFile,
): FindingCounts | undefined {
  const findings = outputs['findings']
  if (step.kind !== 'review' || !Array.isArray(findings)) return undefined
  const prior = state.latest?.['findings']
  return {
    open: findings.length,
    blockingOpen: findings.filter(one => one.blocking === true).length,
    resolved: Array.isArray(prior)
      ? prior.filter((old: { id: string }) => !findings.some(one => one.id === old.id)).length
      : 0,
    new: findings.filter(one => !Array.isArray(prior) || !prior.some(old => old.id === one.id))
      .length,
  }
}

function countsHistory(
  state: RunStateFile,
  id: string,
  round: number | undefined,
  counts?: FindingCounts,
) {
  if (counts === undefined || round === undefined) return state.findingCounts
  return { ...state.findingCounts, [id]: { ...state.findingCounts?.[id], [round]: counts } }
}

function reviewOrigins(step: Step, result: StepResult, state: RunStateFile): StepResult {
  const prior = state.latest?.['findings']
  if (step.kind !== 'review' || !Array.isArray(result['findings'])) return result
  return {
    ...result,
    findings: result['findings'].map(one => ({
      ...one,
      origin: Array.isArray(prior) && prior.some(old => old.id === one.id) ? 'carried' : 'new',
    })),
  }
}

function supervisorAction(
  directive: unknown,
  step: Step,
): 'retry' | 'continue' | 'park' | 'kill' | undefined {
  if (typeof directive !== 'object' || directive === null || !('do' in directive)) return
  if (directive.do === 'continue' && ['review', 'gate', 'approval'].includes(step.kind)) return
  const actions = {
    retry: 'retry',
    continue: 'continue',
    park: 'park',
    wait: 'retry',
    kill: 'kill',
  } as const
  return Object.hasOwn(actions, directive.do as PropertyKey)
    ? actions[directive.do as keyof typeof actions]
    : undefined
}

function applySupervisorAction(
  progress: Progress,
  stepId: string,
  entry: StepRecord,
  { directive, step }: { directive: unknown; step: Step },
) {
  const action = supervisorAction(directive, step)
  if (action)
    progress.steps[stepId] = {
      ...entry,
      state: (
        { retry: 'pending', park: 'needs-decision', kill: 'failed', continue: 'skipped' } as const
      )[action],
      ...(action === 'park' && { summary: 'no answer', reason: 'no-answer' }),
      ...(action === 'kill' && { reason: 'supervisor-kill' }),
      ...(action === 'retry' &&
        typeof directive === 'object' &&
        directive !== null &&
        'prompt' in directive &&
        typeof directive.prompt === 'string' && {
          supervisorPrompt: directive.prompt,
        }),
    }
  return action
}

/** Recover a supervisor directive before reopening an interrupted step. */
export async function recoverSupervisorAction(
  run: RunDirectory,
  stepId: string,
  directive: unknown,
): Promise<boolean> {
  const state = requireState(run)
  const step = addressedSteps(frozenWorkflow(run)).find(candidate => candidate.id === stepId)
  const entry = state.steps[stepId]
  if (!step || !entry) return false
  const progress: Progress = { steps: { ...state.steps }, loops: state.loops }
  const action = applySupervisorAction(progress, stepId, entry, { directive, step })
  if (!action || action === 'park') return false
  await writeState(run, { ...state, steps: progress.steps })
  return true
}

function matchesSupervisorRun(
  run: RunDirectory,
  state: RunStateFile,
  identity: SupervisorEvent['run'],
) {
  return (
    identity.card === state.card &&
    identity.workflow === state.workflow.name &&
    identity.id === basename(run.dir)
  )
}

/** Replay only the reservation for which the host durably accepted the directive. */
export async function replaySupervisorDirective(
  run: RunDirectory,
  event: Pick<SupervisorEvent, 'run' | 'diagnosis'>,
  directive: unknown,
): Promise<void> {
  const { step, attempt, round } = event.run
  const state = requireState(run)
  if (!matchesSupervisorRun(run, state, event.run)) return
  const saved = state.steps[step]
  if (saved?.state === 'exhausted' && saved.round === round && isSupervisorKill(directive)) {
    await writeState(run, {
      ...state,
      steps: { ...state.steps, [step]: killedBySupervisor(saved) },
    })
    return
  }
  if (saved?.state !== 'running' || saved.executions !== attempt || saved.round !== round) return
  await record(run, step, event.diagnosis, { attempt, recoveredDirective: directive })
}

function recordedProgress(
  state: RunStateFile,
  { steps, loops }: Progress,
  outputs: StepRecord['outputs'],
  counts: RunStateFile['findingCounts'],
): RunStateFile {
  return {
    ...state,
    steps,
    ...(counts !== undefined && { findingCounts: counts }),
    ...(loops !== undefined && { loops, latest: mergeOutputs(state.latest, outputs) }),
  }
}

function alignmentLatest(state: RunStateFile, step: Step, result: StepResult) {
  if (step.skill !== 'pair-capability-align-pr' || result['result'] !== 'updated')
    return state.latest
  const latest: Record<string, unknown> = {
    ...state.latest,
    head: (JSON.parse(result.handoff!) as { newHead: string }).newHead,
  }
  delete latest['reviewedHead']
  delete latest['reportPath']
  delete latest['verdict']
  return latest
}

function applyReturn(
  workflow: Workflow,
  state: RunStateFile,
  step: Step,
  result: StepResult,
): RunStateFile {
  const route = step.return
  if (route === undefined || result.status !== 'ok') return state
  const unchanged = route.unchanged !== undefined && result['result'] === 'unchanged'
  const from = workflow.steps.findIndex(
    candidate => candidate.id === (unchanged ? route.unchanged : route.step),
  )
  const steps = { ...state.steps }
  for (const target of workflow.steps.slice(from)) {
    steps[target.id] = { state: 'pending', ...executionHistory(steps[target.id]) }
    for (const child of target.steps ?? []) {
      const id = `${target.id}/${child.id}`
      steps[id] = { state: 'pending', ...executionHistory(steps[id]) }
    }
  }
  const latest = alignmentLatest(state, step, result)
  return {
    ...state,
    steps,
    ...(latest !== undefined && { latest }),
    unchangedReturns: { ...state.unchangedReturns, [step.id]: unchanged },
  }
}

function stopKilledLoop(progress: Progress, action: string | undefined, outer: Step | undefined) {
  if (action === 'kill' && outer?.kind === 'loop')
    progress.steps[outer.id] = { state: 'failed', reason: 'supervisor-kill' }
}

function shouldAdvanceLoop(
  reason: string | undefined,
  childId: string | undefined,
  outer: Step | undefined,
  action: ReturnType<typeof supervisorAction>,
) {
  return (
    (!action || action === 'continue') &&
    !pausesForProcess(reason) &&
    childId !== undefined &&
    outer?.kind === 'loop'
  )
}

const eligibleRiskResult = (kind: KindName, result: StepResult) =>
  result.status === 'ok' ||
  (kind === 'review' && result.status === 'failed' && result['verdict'] === 'changes-requested')

function withClassifiedPrRisk(
  run: RunDirectory,
  state: RunStateFile,
  outer: Step | undefined,
  {
    kind,
    result,
    reviewTier,
  }: { kind: { name: KindName }; result: StepResult; reviewTier?: string | undefined },
): RunStateFile {
  if (kind.name !== 'classify' && kind.name !== 'review') return state
  const tier = kind.name === 'review' ? reviewTier : result['tier']
  if (outer === undefined || typeof tier !== 'string') return state
  if (!eligibleRiskResult(kind.name, result)) return state
  if (!['green', 'yellow', 'red'].includes(tier)) return state
  const inputs = workflowInputs(state, frozenWorkflow(run), outer)
  const { pr, head } = inputs
  return typeof pr === 'number' && typeof head === 'string'
    ? { ...state, prRisk: { pr, head, tier } }
    : state
}

async function classifiedAfterRecord(
  run: RunDirectory,
  state: RunStateFile,
  outer: Step | undefined,
  data: {
    kind: { name: KindName }
    result: StepResult
    progress: Progress
    options: RecordOptions
  },
) {
  const { kind, result, progress, options } = data
  const loopState = outer?.kind === 'loop' ? progress.steps[outer.id]?.state : undefined
  const stops = outer !== undefined && loopState === 'exhausted' && !stepSettled(outer, loopState)
  const reviewTier =
    options.readPrRiskTier && !stops
      ? await options.readPrRiskTier(loopState === 'ok' || loopState === 'exhausted')
      : options.prRiskTier
  return withClassifiedPrRisk(run, state, outer, { kind, result, reviewTier })
}

function resultOutputs(outputs: Parameters<typeof fieldsOf>[0], settled: StepResult) {
  return Object.fromEntries(
    fieldsOf(outputs)
      .filter(name => name in settled)
      .map(name => [name, settled[name]]),
  )
}

async function saveRecordedProgress(
  run: RunDirectory,
  state: RunStateFile,
  outer: Step | undefined,
  data: {
    kind: { name: KindName }
    step: Step
    settled: StepResult
    progress: Progress
    options: RecordOptions
    outputs: StepRecord['outputs']
    stepId: string
    round: number | undefined
    findingCounts: FindingCounts | undefined
  },
) {
  const { kind, settled, progress, options, outputs, stepId, round, findingCounts } = data
  const updated = await classifiedAfterRecord(run, state, outer, {
    kind,
    result: settled,
    progress,
    options,
  })
  const recorded = recordedProgress(
    updated,
    progress,
    outputs,
    countsHistory(state, stepId, round, findingCounts),
  )
  await writeState(run, applyReturn(frozenWorkflow(run), recorded, data.step, settled))
}

function isWatchdogStall(previous: StepRecord | undefined, result: StepResult) {
  const fault = previous?.attempts?.at(-1)
  return result.status !== 'ok' && fault?.kind === 'idle' && fault.attempt === previous?.executions
}

async function superviseStep(
  run: RunDirectory,
  state: RunStateFile,
  id: string,
  { result, recovered }: { result: StepResult; recovered?: unknown },
) {
  if (recovered !== undefined) return recovered
  const supervisor = frozenWorkflow(run).supervisor
  // A watcher already got `stall` from the host when the idle timeout first fired.
  const trigger =
    isWatchdogStall(state.steps[id], result) &&
    supervisor?.mode !== 'watch' &&
    supervisor?.on.includes('stall')
      ? 'stall'
      : result.status
  return superviseOutcome(run, state, id, { result, trigger })
}

async function saveSupervisedProgress(
  run: RunDirectory,
  state: RunStateFile,
  outer: Step | undefined,
  outcome: Parameters<typeof saveRecordedProgress>[3],
) {
  await saveWithSupervisedExhaustion(run, state, outcome.progress, () =>
    saveRecordedProgress(run, state, outer, outcome),
  )
}

function recordedStepEntry(
  previous: StepRecord | undefined,
  options: RecordOptions,
  {
    settled,
    outputs,
    round,
    findingCounts,
  }: Pick<
    Parameters<typeof saveRecordedProgress>[3],
    'settled' | 'outputs' | 'round' | 'findingCounts'
  >,
) {
  return {
    ...recordOf(settled, outputs ?? {}, round, previous),
    ...(findingCounts !== undefined && { findingCounts }),
    ...executionOf(previous?.pendingSuccess === undefined ? options : previous),
    ...fallbackOf(previous),
    ...retryAfter(settled.status, previous, options.invalidatePendingSuccess),
  }
}

/**
 * Records the result of a step: validated against its kind (a result that breaks the contract is
 * recorded `failed`, `invalid-result`), written to `steps/<id>/result.json`, then to `state.json`.
 * `output` is the agent's final message, kept as `steps/<id>/output.log`. The executing host and
 * engine identity go into `state.json`, including when a different host confirms a staged result.
 */
function validAlignmentHead(settled: StepResult, state: RunStateFile): boolean {
  try {
    const handoff = JSON.parse(settled.handoff ?? '') as Record<string, unknown>
    return (
      handoff['oldHead'] === state.latest?.['head'] &&
      typeof handoff['newHead'] === 'string' &&
      /^[0-9a-f]{40}$/.test(handoff['newHead'])
    )
  } catch {
    return false
  }
}

function alignmentResult(step: Step, settled: StepResult, state: RunStateFile): StepResult {
  if (
    step.return === undefined ||
    step.skill !== 'pair-capability-align-pr' ||
    settled.status !== 'ok' ||
    settled['result'] !== 'updated' ||
    validAlignmentHead(settled, state)
  )
    return settled
  return {
    status: 'failed',
    reason: 'invalid-result',
    summary: 'Alignment did not provide a valid published head.',
  }
}

function settledStepResult(
  step: Step,
  result: unknown,
  state: RunStateFile,
  kind: StepKind,
): StepResult {
  const settled = settle(kind, result)
  return alignmentResult(step, reviewOrigins(step, boundedHandoff(settled), state), state)
}

export async function record(
  run: RunDirectory,
  stepId: string,
  result: unknown,
  outputOrOptions?: string | RecordOptions,
): Promise<StepResult> {
  const options = recordOptions(outputOrOptions)
  const state = requireState(run)
  const previous = state.steps[stepId]
  checkAttempt(stepId, previous, options.attempt)
  const { step, outer, childId } = launchable(run, stepId)
  const kind = kindOf(step.kind)
  const settled = settledStepResult(step, result, state, kind)
  const round = childId === undefined ? undefined : loopRound(state, outer)
  await writeResult(run, resultDir(run, stepId, round), settled, options.output)
  const outputs = resultOutputs(kind.outputs, settled)
  const findingCounts = reviewFindingCounts(step, outputs, state)
  const entry = recordedStepEntry(previous, options, { settled, outputs, round, findingCounts })
  const directive = await superviseStep(run, state, stepId, {
    result: settled,
    recovered: options.recoveredDirective,
  })
  const initial: Progress = { steps: { ...state.steps, [stepId]: entry }, loops: state.loops }
  const action = applySupervisorAction(initial, stepId, entry, { directive, step })
  const progress: Progress =
    shouldAdvanceLoop(settled.reason, childId, outer, action) && outer?.kind === 'loop'
      ? await advanceLoop(
          { state, outer, child: step, status: settled.status, outputs },
          initial.steps,
          options.evaluateUntil ?? run.evaluateUntil,
        )
      : initial
  stopKilledLoop(progress, action, outer)
  await saveSupervisedProgress(run, state, outer, {
    kind,
    step,
    settled,
    progress,
    options,
    outputs,
    stepId,
    round,
    findingCounts,
  })
  run.emit?.({ event: 'step-end', step: stepId, status: settled.status })
  if (!action) observeEscalation(run, { id: stepId, round }, step, settled)
  observeExhaustion(run, progress)
  return settled
}
