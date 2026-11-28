import { workflowDefaultSkill } from './skill-probe'
import {
  batchWaitDirectory,
  blockedReviewTarget,
  saveReviewHead,
  checkpointVersion,
  savedRunState,
  savedWorkflow,
} from './workflow-saved-state'
import { prepareReplayHead } from './workflow-worktree'
import { basename, extname, join, resolve } from 'path'
import { createHash } from 'crypto'
import { stripVTControlCharacters } from 'util'
import type { FileSystemService } from '@pair/content-ops'
import {
  ENGINE_CREDITS_EXHAUSTED,
  skillForStep,
  cardStateOf,
  cardStateToConfirm,
  checkAgentResult,
  completedRun,
  faultsOf,
  observeRun,
  recoverTerminalFaults,
  telemetryWriter,
  effectiveSelection,
  escalationAction,
  checkAgainstEngines,
  checkWorkflowSkills,
  describeSettings,
  expandedWorkflowSource,
  formatError,
  interactiveOf,
  hasConfigurationTiers,
  hasLegacyRunTelemetry,
  kindByName,
  addressedSteps,
  assignmentFor,
  effectiveConfiguration,
  migrateRunTelemetry,
  parseWorkflow,
  pendingMergeClosure,
  record,
  resumeEngineWarnings,
  runSteps,
  settingsFor,
  start,
  stepSettled,
  stoppedApproval,
  stoppedLoop,
  untilOnMax,
  untilStep,
  type AgentLaunchResult,
  type Assignment,
  type CardState,
  type Configuration,
  type Filter,
  type RunDirectory,
  type RunOutcome,
  type StepResult,
  type StepFaults,
  type Started,
  type StartOptions,
  type ResultFacts,
  type ResolvedAssignment,
  type StepEvent,
  type StepLaunch,
  type StepReplay,
  type StepSettings,
  type Step,
  type Usage,
  type Validation,
  type Workflow,
  type WorkflowHost,
  type WorkflowsConfig,
} from '@pair/workflows'
import {
  approvalPlatform,
  hostSteps,
  refreshReplayInputs,
  riskTagFamily,
  worktreeMismatch,
} from '@pair/workflows/cli'
import { prepareCardWorktree } from '@pair/workflows/worktree'
import { loadConfigWithOverrides } from '#config'
import type { Config } from '#registry'
import type { RunCommandConfig, RunWorkflowRequest } from './parser'
import type { RunHandlerDependencies } from './run-context'
import {
  declaredEngine,
  declaredEngineModel,
  declaredRunIdleTimeout,
  projectWorkingArea,
  resolveAutonomyFor,
  withRunAgentRunner,
} from './run-context'
import {
  assertEngineAvailable,
  describeEngineResolution,
  resolveEngine,
  type ExecutableProbe,
  type ResolvedEngine,
} from './resolve-engine'
import { ghBoard } from './card-board'
import {
  MACROSTATES,
  readStateMapping,
  readyBoardState,
  resolveCardReadiness,
  resolveMacrostate,
  type StateMapping,
} from './card-readiness'
import { createExecutableProbe } from './path-probe'
import { ENGINES, isEngineId, type EngineDefinition } from './engines'
import {
  engineFacts,
  resolveConfiguration,
  workflowTierErrors,
  type ConfigurationPlan,
} from './workflow-configuration'
import { isSafePromptText } from './prompt-safety'
import {
  WAY_OF_WORKING,
  checkWorkflow,
  locateWorkflow,
  reportValidation,
  workflowSkillContext,
  type Located,
} from './workflow-source'
import { acquireRunLock } from './run-lock'
import { acquireCardLock } from './card-lock'
import type { BatchOutcome } from './workflow-batch'
import {
  matchesWorkflowCard,
  selectionBoardError,
  readWorkflowCard,
  readWorkflowPrHead,
  readWorkflowCards,
  type WorkflowCard,
} from './workflow-selection'
import { assignWorkflowCard, workflowOperation } from './workflow-facts'
import { isInterrupted, whileInterruptible } from './interrupt'
import { resolveIdleTimeout, spawnIteration, type SpawnIterationInput } from './spawn'
import {
  finalTextOf,
  noTerminalEvent,
  reportedModelOf,
  type IterationResult,
} from './stream-reader'
import { observeEngineEvent, type EngineObservation } from './telemetry'
import { createConsoleSink, routeConsoleTo, type ConsoleSink } from './run-renderer'
import { mainCheckoutOrCwd, readRunnableCard, resolveBranch, runSetupCommand } from './cycle-wiring'
import { runHostProcess } from './host-process'
import { workflowMerge } from './workflow-merge'
import {
  createCycleScriptsBridge,
  locateCycleScripts,
  readCycleDefaults,
  resolveCycleWorktreeRoot,
} from './cycle-scripts'

/**
 * `pair run <workflow> --card <id>` — the host of `@pair/workflows` (US-652).
 *
 * The package decides what runs next and what a result means; this module owns what the package
 * must not touch: the workflow file, the card, the engine process, the worktree, the lock, the console.
 */

const RISK_MATRIX = '.pair/adoption/tech/risk-matrix.md'

/** Injected in tests: no real agent, tracker or git. */
export interface WorkflowHostDependencies {
  /** One agent process (shipped: `spawnIteration`). */
  readonly runIteration?: (input: SpawnIterationInput) => Promise<IterationResult>
  /** The card's title, or why it cannot be run (shipped: the PM adapter read). */
  readonly readCard?: typeof readRunnableCard
  readonly readSelection?: typeof readWorkflowCards
  readonly readResultFacts?: (step: StepLaunch, result: StepResult) => Promise<ResultFacts>
  /** Creates or reuses the card's worktree and returns its path (shipped: the cycle's own mechanism). */
  readonly prepareWorktree?: (input: WorktreeInput) => Promise<string>
  /** Whether an executable is on PATH (shipped: a PATH probe). */
  readonly engineAvailable?: ExecutableProbe
  /** Sets the card's board state to a board literal (shipped: `ghBoard`, the adopted GitHub Projects board). */
  readonly board?: {
    /** The card's current board literal; null when it has none. */
    getState(card: string): Promise<string | null>
    /** Resolves once the new state is confirmed. */
    setState(card: string, boardState: string): Promise<void>
  }
}

export interface WorktreeInput {
  readonly fs: FileSystemService
  readonly project: Config
  readonly cwd: string
  readonly main: string
  readonly card: string
  readonly title: string
}

export interface Services {
  readonly fs: FileSystemService
  readonly deps: RunHandlerDependencies
}

/** The cycle's own worktree mechanism: `<worktree root>/<card>`, the card's branch, the setup command on a fresh one. */
async function cycleWorktree(input: WorktreeInput): Promise<string> {
  const location = locateCycleScripts(input.fs, input.project, input.cwd)
  const bridge = createCycleScriptsBridge(location, input.cwd)
  return prepareCardWorktree(
    {
      main: input.main,
      story: input.card,
      base: readCycleDefaults(location).baseBranch,
      worktreeRoot: resolveCycleWorktreeRoot(location, input.main, undefined),
    },
    {
      worktree: bridge.worktree,
      resolveBranch: pr => resolveBranch(input.card, input.title, pr, input.cwd),
      async linkedPr() {
        const platform = approvalPlatform((action, card, data) =>
          workflowOperation(() => location.scriptsDir, input.cwd, { action, card, data }),
        )
        return (await platform.target(input.card)).pr
      },
      setup: runSetupCommand,
    },
  )
}

interface Resolved {
  readonly defaultSkill: ReturnType<typeof workflowDefaultSkill>
  readonly checkSkills: NonNullable<Validation['checkSkills']>
  readonly workflow: Workflow
  readonly source: Located
  readonly project: Config
  readonly engine: ResolvedEngine
  /** The configuration this run launches with, when one applies. */
  readonly configuration?: ConfigurationPlan
  readonly cardLabels?: readonly string[] | undefined
  readonly main: string
  readonly cwd: string
  readonly sources: Record<string, string>
}

function reportConfigurationErrors(errors: readonly string[]): void {
  errors.forEach(error => console.error(`  ${error}`))
  console.error(`  Refused: ${String(errors.length)} error(s); nothing was launched.`)
}

export function workflowConfiguration(
  config: RunCommandConfig,
  request: RunWorkflowRequest,
  services: Services,
  at: Resolved,
) {
  const { fs } = services
  return resolveConfiguration({
    fs,
    cwd: at.cwd,
    main: at.main,
    project: at.project,
    workflow: at.workflow,
    labels: at.cardLabels,
    flag: request.config,
    override: request.configOverride,
    engineFlag: config.engine,
    engine: at.engine.engine.id,
    probe: services.deps.workflow?.engineAvailable ?? createExecutableProbe(fs),
  })
}

/** The configuration of the run, its warnings and refusals printed; `undefined`: refused. */
export function configureWorkflowRun(
  config: RunCommandConfig,
  request: RunWorkflowRequest,
  services: Services,
  at: Resolved,
): Resolved | undefined {
  const outcome = workflowConfiguration(config, request, services, at)
  outcome.warnings.forEach(warning => console.log(`  Warning: ${warning}`))
  if (outcome.errors.length > 0) {
    reportConfigurationErrors(outcome.errors)
    return undefined
  }
  const resolved = {
    ...at,
    ...(outcome.plan && { configuration: outcome.plan }),
  }
  if (config.dryRun && !checkConfiguredSkills(services.fs, resolved, resolved.cwd)) return undefined
  if ((config.verbose || config.dryRun) && outcome.plan === undefined)
    console.log(`  ${describeEngineResolution(at.engine)}`)
  return resolved
}

function needsExecutionSkillCheck(opened: Opened, fs: FileSystemService): boolean {
  const { resolved, request, runDir } = opened
  return (
    !savedRunState(request, runDir, fs) ||
    (request.reconfigure === true &&
      resolved.configuration !== undefined &&
      !completedRun(
        { files: fs, dir: runDir },
        { card: request.card, workflow: resolved.workflow.name },
      ))
  )
}

function checkConfiguredSkills(fs: FileSystemService, at: Resolved, cwd: string): boolean {
  const errors = at.checkSkills(
    workflowSkillContext(fs, at.project, cwd, {
      configuration: at.configuration?.configuration,
      engine: at.engine.engine.id,
    }),
  )
  reportValidation({ errors, warnings: [] })
  return errors.length === 0
}

function resumeWorkflow(
  fs: Services['fs'],
  request: RunWorkflowRequest,
  source: Located,
  { main, sources }: { main: string; sources: Record<string, string> },
): Validation | undefined {
  const original = parseWorkflow(source.text, source.file).workflow
  const runId =
    request.runId ??
    `${original?.name ?? basename(source.file, extname(source.file))}-${request.card}`
  const runDir = join(main, '.pair/working/runs', runId)
  const frozen = join(runDir, 'workflow.yaml')
  const manifest = join(runDir, 'sources.json')
  if (request.restart || !fs.existsSync(frozen) || !fs.existsSync(manifest)) return undefined
  const recorded = JSON.parse(fs.readFileSync(manifest)) as Record<string, string>
  for (const file of Object.keys(recorded)) {
    if (fs.existsSync(file))
      sources[file] = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  }
  const { workflow, errors } = parseWorkflow(fs.readFileSync(frozen), source.file, true)
  return { ...(workflow !== undefined && { workflow }), errors, warnings: [] }
}

/** Validate the workflow and tier declarations before looking up card labels. */
function reportResolvedWorkflow(config: RunCommandConfig, file: string, checked: Validation) {
  if (config.verbose || config.dryRun)
    console.log(`pair run ${basename(file, extname(file))} — ${file}`)
  reportValidation(checked)
}

export function resolveWorkflowDefinition(
  config: RunCommandConfig,
  request: RunWorkflowRequest,
  services: Services,
  resume = true,
): Resolved | undefined {
  const { fs } = services
  const cwd = resolve(config.cwd ?? fs.currentWorkingDirectory())
  const main = mainCheckoutOrCwd(cwd)
  const project = loadConfigWithOverrides(fs, { projectRoot: cwd }).config
  const source = locateWorkflow(fs, { cwd, main }, request.name)
  const sources: Record<string, string> = {
    [source.file]: createHash('sha256').update(source.text).digest('hex'),
  }
  const engine = withRunAgentRunner(
    resolveEngine({ flag: config.engine, declared: declaredEngine(project) }),
    project,
  )
  const checked: Validation =
    (config.dryRun || !resume
      ? undefined
      : resumeWorkflow(fs, request, source, { main, sources })) ??
    checkWorkflow(fs, project, { cwd, main, sources, engine: engine.engine.id }, source)
  reportResolvedWorkflow(config, source.file, checked)
  if (checked.workflow === undefined) return undefined
  const workflow = checked.workflow
  const errors = workflowTierErrors({ fs, cwd, main, project })
  if (errors.length > 0) {
    reportConfigurationErrors(errors)
    return undefined
  }
  return {
    defaultSkill: workflowDefaultSkill(fs, project, cwd),
    checkSkills: checked.checkSkills ?? (context => checkWorkflowSkills(workflow, context)),
    workflow,
    source: expandedWorkflowSource(workflow, source),
    project,
    engine,
    main,
    cwd,
    sources,
  }
}

export function usesTierLabels(
  resolved: Resolved,
  request: Pick<RunWorkflowRequest, 'config'>,
): boolean {
  return (
    request.config === undefined &&
    hasConfigurationTiers(
      resolved.project['workflows'] as WorkflowsConfig | undefined,
      resolved.workflow.name,
    )
  )
}

const workflowRunDir = (resolved: Resolved, request: RunWorkflowRequest) =>
  join(
    resolved.main,
    '.pair/working/runs',
    request.runId ?? `${resolved.workflow.name}-${request.card}`,
  )

export function frozenTierLabels(
  resolved: Resolved,
  request: RunWorkflowRequest,
  fs: FileSystemService,
) {
  const saved = savedRunState(request, workflowRunDir(resolved, request), fs)
  return saved?.workflow.name === resolved.workflow.name ? (saved.cardLabels ?? []) : undefined
}

/** Mapped routing resolves synchronously with the facts already read. */
export function resolveWorkflowRun(
  config: RunCommandConfig,
  request: RunWorkflowRequest,
  services: Services,
  { resume = true, card }: { resume?: boolean; card?: WorkflowCard } = {},
): Resolved | undefined {
  const resolved = resolveWorkflowDefinition(config, request, services, resume)
  if (resolved === undefined) return undefined
  const labels = usesTierLabels(resolved, request)
    ? (frozenTierLabels(resolved, request, services.fs) ?? card?.labels)
    : undefined
  return configureWorkflowRun(config, request, services, { ...resolved, cardLabels: labels })
}

/** What a recorded step says: its summary, then its reason and detail when it has them. */
function explain(event: StepEvent | undefined, verbose = true): string {
  if (event === undefined) return 'no step was recorded'
  const detail = consoleDetail(event.detail, verbose)
  const reason = event.reason === undefined ? '' : ` (${event.reason}${detail})`
  const summary = event.summary ?? ''
  return verbose ? `${summary}${reason}` : `${summary}${reason}`.replace(/\s+/g, ' ')
}

function consoleDetail(detail: string | undefined, verbose: boolean): string {
  if (detail === undefined) return ''
  if (!verbose && /[\r\n]/.test(detail))
    return /host command timed out after [0-9]+ms/.exec(detail)?.[0].replace(/^/, ': ') ?? ''
  return `: ${detail}`
}

const stepLine = (event: StepEvent): string => `  ${event.step}: ${event.state} — ${explain(event)}`

interface Launch {
  readonly config: RunCommandConfig
  readonly resolved: Resolved
  readonly services: Services
  readonly worktree: string
  readonly runDir: string
  /** The run's frozen configuration; absent: the run's one engine and its declared model for every step. */
  readonly effective?: Configuration | undefined
}

/** What a step launches with: its configuration's resolution, or the run's own engine and declared model. */
function stepSettings(
  resolved: Resolved,
  effective: Configuration | undefined,
  step: { readonly id: string; readonly alias?: string },
): StepSettings {
  const { id } = resolved.engine.engine
  if (effective === undefined)
    return { engine: id, model: declaredEngineModel(resolved.project, id) }
  const { engine, model, effort } = settingsFor(effective, step, resolved.workflow.aliases)
  return {
    engine,
    model: model ?? declaredEngineModel(resolved.project, engine),
    effort: engineOf(resolved, engine).effortArgs ? effort : undefined,
  }
}

function stepSkill(
  resolved: Resolved,
  effective: Configuration | undefined,
  step: Pick<Step, 'id' | 'kind' | 'skill'>,
) {
  return skillForStep(step, resolved.defaultSkill, effective?.steps?.[step.id]?.skill)
}

/** The engine of a step: the run's own, or the one the configuration names for it. */
function engineOf(resolved: Resolved, id: string): EngineDefinition {
  return id === resolved.engine.engine.id || !isEngineId(id)
    ? resolved.engine.engine
    : withRunAgentRunner(resolveEngine({ flag: id }), resolved.project).engine
}

/** Per engine, once: its autonomy arguments (a workflow run is always autonomous; only an escalation stops it) and idle timeout. */
function policiesOf({ config, resolved, services }: Launch) {
  const policies = new Map<string, { autonomyArgs: readonly string[]; idle: number }>()
  return (engine: EngineDefinition) => {
    const known = policies.get(engine.id)
    if (known !== undefined) return known
    const made = {
      autonomyArgs: resolveAutonomyFor(
        engine,
        { ...config, autonomous: true },
        resolved.main,
        services.fs,
      ).args,
      idle: resolveIdleTimeout({
        flag: config.idleTimeoutSeconds,
        declared: declaredRunIdleTimeout(resolved.project, engine.id),
      }).seconds,
    }
    policies.set(engine.id, made)
    return made
  }
}

function agentOutcome(
  result: IterationResult,
  final: string | undefined,
  elapsedMs: number,
): AgentLaunchResult {
  const { stoppedBy, ...process } = result.process ?? {
    exitCode: null,
    signal: null,
    elapsedMs,
    stderrTail: [],
  }
  // The stream reader reports a work HALT on a successful terminal event as an iteration failure.
  const terminalSucceeded = result.outcome === 'success' || result.cause === 'halted'
  if (stoppedBy === undefined && terminalSucceeded && final !== undefined) return { final, process }
  const cleanExitWithoutResult = process.exitCode === 0 && noTerminalEvent(result)
  const kind =
    stoppedBy ?? (result.outcome === 'success' || cleanExitWithoutResult ? 'no-result' : 'crash')
  return { fault: { kind, detail: result.detail, ...process } }
}

function stderrOptions(run: Launch, stepId: string) {
  if (run.config.verbose) return {}
  return {
    onStderr: async (line: string) => {
      try {
        await run.services.fs.appendFile(join(run.runDir, 'stderr.log'), `[${stepId}] ${line}\n`)
      } catch {
        console.log(line)
      }
    },
  }
}

function lostSession(
  engine: EngineDefinition,
  id: string,
  result: IterationResult,
  missingResume: boolean,
): boolean {
  const process = result.process
  if (
    result.outcome !== 'failed' ||
    result.cause !== undefined ||
    process === undefined ||
    process.stoppedBy !== undefined ||
    process.signal !== null ||
    process.exitCode === null ||
    process.exitCode === 0
  )
    return false
  return (
    missingResume ||
    [result.detail, ...process.stderrTail].some(line =>
      engine.resume?.isMissing(stripVTControlCharacters(line).trim(), id),
    )
  )
}

function watchAgent(
  engine: EngineDefinition,
  kind: StepLaunch['kind'],
  meter: (usage: Usage) => void,
  resumeSessionId: string | undefined,
) {
  let text: string | undefined
  let actualModel: string | undefined
  let observed: EngineObservation = {}
  let missingResume = false
  return {
    onEvent(payload: unknown) {
      if (
        resumeSessionId !== undefined &&
        engine.resume?.isMissingEvent?.(payload, resumeSessionId)
      ) {
        missingResume = true
        return // The pre-turn error echoes the requested id without starting a session.
      }
      text = finalTextOf(engine, payload, text)
      actualModel = reportedModelOf(engine, payload) ?? actualModel
      observed = observeEngineEvent(observed, engine.id, payload)
      const { tokens } = observed
      if (typeof tokens === 'object')
        meter({ read: tokens.freshIn, cached: tokens.cachedIn, written: tokens.out })
    },
    shouldFinalizeLastMessage: () =>
      text === undefined || !checkAgentResult(text, kindByName[kind]).valid,
    finish(result: IterationResult, settings: StepSettings, elapsedMs: number): AgentLaunchResult {
      const final = result.lastMessage ?? text
      if (
        resumeSessionId !== undefined &&
        observed.sessionId === undefined &&
        final === undefined &&
        lostSession(engine, resumeSessionId, result, missingResume)
      )
        return { sessionMissing: true }
      const outcome = agentOutcome(result, final, elapsedMs)
      if (!('final' in outcome))
        return { ...outcome, settings, model: actualModel, sessionId: observed.sessionId }
      const model = actualModel ?? (engine.modelFlag ? settings.model : undefined)
      const sessionId = observed.sessionId ?? resumeSessionId
      return { ...outcome, model, settings, sessionId }
    },
  }
}

/** One agent per step, in the card's worktree, on the engine, model and effort its settings say. */
type AlignmentFacts = {
  pr: number
  ref: string
  expectedHead: string
  baseRef: string
  baseSha: string
  remote: string
  repository: string
}

async function alignmentFacts(run: Launch, step: StepLaunch): Promise<AlignmentFacts> {
  const card = step.inputs['card']
  const expectedHead = step.inputs['gatedHead']
  const pr = step.inputs['pr']
  if (typeof card !== 'string' || typeof expectedHead !== 'string')
    throw new Error('missing alignment identity')
  const value = (await workflowOperation(
    () => locateCycleScripts(run.services.fs, run.resolved.project, run.resolved.cwd).scriptsDir,
    run.resolved.cwd,
    { action: 'pr-alignment', card, data: { expectedHead } },
  )) as AlignmentFacts
  const sha = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v)
  const ref = (v: unknown) => typeof v === 'string' && /^refs\/heads\/[^\s]+$/.test(v)
  if (!value || String(value.pr) !== String(pr) || value.expectedHead !== expectedHead)
    throw new Error('unreadable alignment identity')
  if (
    ![value.expectedHead, value.baseSha].every(sha) ||
    ![value.ref, value.baseRef].every(ref) ||
    !/^[a-zA-Z0-9._-]+$/.test(value.remote)
  )
    throw new Error('unreadable alignment facts')
  return value
}

function validUpdated(
  result: StepResult,
  handoff: Record<string, unknown>,
  facts: AlignmentFacts,
): boolean {
  const head = handoff['newHead']
  return (
    result.status === 'ok' &&
    handoff['oldHead'] === facts.expectedHead &&
    typeof head === 'string' &&
    /^[0-9a-f]{40}$/.test(head) &&
    head !== facts.expectedHead &&
    handoff['baseSha'] === facts.baseSha
  )
}

function validFailure(result: StepResult, handoff: Record<string, unknown>): boolean {
  if (result.status !== 'failed') return false
  const paths = handoff['paths']
  if (handoff['status'] === 'conflict')
    return (
      Array.isArray(paths) &&
      paths.length > 0 &&
      paths.every(path => typeof path === 'string' && path.length > 0)
    )
  const reason = handoff['reason']
  return handoff['status'] === 'error' && typeof reason === 'string' && reason.length > 0
}

function validAlignment(final: string, facts: AlignmentFacts): boolean {
  const checked = checkAgentResult(final, kindByName.generic)
  if (!checked.valid) return false
  const result: StepResult = checked.result
  try {
    const handoff = JSON.parse(String(result.handoff)) as Record<string, unknown>
    if (handoff['status'] !== result['result']) return false
    if (handoff['status'] === 'unchanged')
      return result.status === 'ok' && handoff['head'] === facts.expectedHead
    if (handoff['status'] === 'updated') return validUpdated(result, handoff, facts)
    return validFailure(result, handoff)
  } catch {
    return false
  }
}

function rawLauncher(run: Launch) {
  const { config, resolved, services } = run
  const policyOf = policiesOf(run)
  const runIteration = services.deps.workflow?.runIteration ?? spawnIteration
  return async (
    step: StepLaunch,
    message: string,
    meter: (usage: Usage) => void,
    resumeSessionId?: string,
  ): Promise<AgentLaunchResult> => {
    const settings = stepSettings(resolved, run.effective, stepOf(resolved, step.id))
    const engine = engineOf(resolved, settings.engine)
    const { autonomyArgs, idle } = policyOf(engine)
    const { onEvent, shouldFinalizeLastMessage, finish } = watchAgent(
      engine,
      step.kind,
      meter,
      resumeSessionId,
    )
    const started = performance.now()
    const result = await runIteration({
      engine,
      promptText: message,
      resumeSessionId,
      cwd: run.worktree,
      autonomyArgs,
      model: settings.model,
      effort: settings.effort,
      timeoutSeconds:
        step.timeoutMinutes === undefined
          ? config.iterationTimeoutSeconds
          : step.timeoutMinutes * 60,
      diagnoseProcess: true,
      ...stderrOptions(run, step.id),
      idleTimeoutSeconds: idle,
      shouldFinalizeLastMessage,
      onEvent,
    })
    // An interrupted run records nothing: the step stays `running` on disk and runs again at the next launch.
    if (isInterrupted()) throw new Error('interrupted')
    const outcome = finish(result, settings, Math.round(performance.now() - started))
    return outcome
  }
}

function launcher(run: Launch) {
  const launch = rawLauncher(run)
  const { resolved } = run
  return async (
    step: StepLaunch,
    message: string,
    meter: (usage: Usage) => void,
    resumeSessionId?: string,
  ): Promise<AgentLaunchResult> => {
    const alignment =
      stepSkill(resolved, run.effective, stepOf(resolved, step.id)) === 'pair-capability-align-pr'
    let facts: AlignmentFacts | undefined
    if (alignment) {
      try {
        facts = await alignmentFacts(run, step)
      } catch {
        return {
          final:
            '```json\n{"status":"failed","summary":"Alignment facts unavailable","reason":"invalid-result"}\n```',
        }
      }
      message += `\n\nAuthoritative alignment inputs: ${JSON.stringify({ ...facts, worktree: run.worktree })}`
    }
    const outcome = await launch(step, message, meter, resumeSessionId)
    return verifyAlignment(run, step, facts, outcome)
  }
}

function matchesAlignmentTarget(observed: unknown, pr: number, head: string | undefined): boolean {
  return (
    typeof observed === 'object' &&
    observed !== null &&
    'pr' in observed &&
    observed.pr === pr &&
    'head' in observed &&
    observed.head === head
  )
}

async function verifyAlignment(
  run: Launch,
  step: StepLaunch,
  facts: AlignmentFacts | undefined,
  outcome: AgentLaunchResult,
): Promise<AgentLaunchResult> {
  if (facts && 'final' in outcome) {
    let valid = validAlignment(outcome.final, facts)
    if (valid) {
      const result = checkAgentResult(outcome.final, kindByName.generic).result
      if (result.status === 'ok') {
        const handoff = JSON.parse(String(result.handoff)) as {
          status: string
          head?: string
          newHead?: string
        }
        try {
          const observed = await workflowOperation(
            () =>
              locateCycleScripts(run.services.fs, run.resolved.project, run.resolved.cwd)
                .scriptsDir,
            run.resolved.cwd,
            { action: 'approval-target', card: String(step.inputs['card']) },
          )
          valid = matchesAlignmentTarget(
            observed,
            facts.pr,
            handoff['status'] === 'updated' ? handoff['newHead'] : handoff['head'],
          )
        } catch {
          valid = false
        }
      }
    }
    if (!valid)
      return {
        ...outcome,
        final:
          '```json\n{"status":"failed","summary":"Invalid alignment result","reason":"invalid-result"}\n```',
      }
  }
  return outcome
}

function resumeCommand(request: RunWorkflowRequest): string {
  const runId = request.runId === undefined ? '' : ` --run-id ${request.runId}`
  return `pair-cli run ${request.name} --card ${request.card}${runId}`
}

const INTERACTIVE_PARK = {
  status: 'needs-decision',
  reason: 'interactive-step',
  summary: 'This step needs the conversation in an agent session',
} as const

type Ending = (at: string, why: string, resume: string) => string

/** `failed` exits 1 with its reason; `parked` exits 0 with what is needed and the command that resumes it. */
const ENDINGS: Readonly<Record<RunOutcome['run'], { status: string; exit: number; line: Ending }>> =
  {
    done: { status: 'completed', exit: 0, line: () => 'done — every step is ok.' },
    skipped: {
      status: 'skipped',
      exit: 0,
      line: (at, why, resume) => `skipped at step ${at} — ${why}. Resume with: ${resume}`,
    },
    failed: {
      status: 'failed',
      exit: 1,
      line: (at, why, resume) =>
        `failed at step ${at} — ${why}. Fix it, then resume with: ${resume}`,
    },
    parked: {
      status: 'awaiting-human',
      exit: 0,
      line: (at, why, resume) =>
        `parked at step ${at} — it needs a person: ${why}. Resume with: ${resume}`,
    },
  }

function reportProcessFaults(faults: readonly StepFaults[] = []): void {
  for (const { step, attempts } of faults) {
    for (const {
      attempt,
      round,
      kind,
      detail,
      exitCode,
      signal,
      elapsedMs,
      stderrTail,
    } of attempts) {
      const location = round === undefined ? step : `${step} round ${round}`
      const process = `exit=${exitCode ?? 'unknown'}, signal=${signal ?? 'none'}, elapsed=${elapsedMs}ms`
      console.log(
        `  Process fault — ${location} attempt ${attempt} (${kind}): ${detail} [${process}]`,
      )
      for (const line of stderrTail) console.log(`  stderr: ${line}`)
    }
  }
}

const runEndStatus = (outcome: RunOutcome) =>
  outcome.last?.reason === ENGINE_CREDITS_EXHAUSTED ? 'paused' : ENDINGS[outcome.run].status

function conclude(
  outcome: RunOutcome,
  { request, runDir }: Opened,
  sink: ConsoleSink,
  verbose: boolean,
): number {
  const ending = ENDINGS[outcome.run]
  const why = explain(outcome.last, verbose)
  sink.event({
    event: 'card-end',
    card: request.card,
    status: runEndStatus(outcome),
    ...(outcome.run !== 'done' && { reason: why }),
  })
  const resume =
    outcome.run === 'parked' && outcome.last?.reason === INTERACTIVE_PARK.reason
      ? `pair-workflow-run ${basename(runDir)}`
      : resumeCommand(request)
  if (verbose || !sink.inPlace)
    console.log(`  Run: ${ending.line(outcome.last?.step ?? '?', why, resume)}`)
  return ending.exit
}

interface Opened {
  readonly resolved: Resolved
  readonly request: RunWorkflowRequest
  readonly runDir: string
  readonly title: string
  /** The run's frozen configuration (the copy on disk), when it has one. */
  readonly effective?: Configuration | undefined
  /** The card's worktree, where gate commands run. */
  readonly worktree?: string
  readonly report?: (outcome: BatchOutcome) => void
  readonly watch?: (runDir: string) => boolean
  readonly flagStep?: string
  readonly closureOnly?: true
  readonly telemetryWarned?: boolean
}

function hostCardFacts(resolved: Resolved, cardId: string, { fs, deps }: Services) {
  const readCard = () => readWorkflowCard({ fs, ...resolved }, cardId)
  const readResultFacts =
    deps.workflow?.readResultFacts ??
    (async (step: StepLaunch, result: StepResult): Promise<ResultFacts> => {
      if (step.kind === 'implement')
        return { head: await readWorkflowPrHead({ fs, ...resolved }, Number(result['pr'])) }
      const card = await readCard()
      if (card.boardError !== undefined) throw new Error(card.boardError)
      return { card: { ...card, boardStatus: card.boardState } }
    })
  return {
    async card() {
      const { labels, boardState, boardError } = await readCard()
      return {
        labels,
        ...(boardState !== null && { status: boardState }),
        ...(boardError !== undefined && { statusError: boardError }),
      }
    },
    async readResultFacts(step: StepLaunch, result: StepResult) {
      const facts = await readResultFacts(step, result)
      if (facts.card === undefined) return facts
      const path = join(resolved.main, RISK_MATRIX)
      const family = riskTagFamily(fs.existsSync(path) ? fs.readFileSync(path) : undefined)
      return family === undefined ? facts : { ...facts, riskTagFamily: family }
    },
  }
}

/** What the package asks of this host besides an agent: the card's facts, and the steps it runs itself. */
function hostKindsOf(
  { resolved, request, runDir, worktree, flagStep }: Opened,
  services: Services,
): Pick<
  WorkflowHost,
  'card' | 'readResultFacts' | 'assignCard' | 'commentOnCard' | 'warn' | 'perform' | 'runGates'
> {
  const { fs } = services
  const path = join(resolved.main, WAY_OF_WORKING)
  const way = fs.existsSync(path) ? fs.readFileSync(path) : ''
  const scriptDir = () => locateCycleScripts(fs, resolved.project, resolved.cwd).scriptsDir
  const reply =
    flagStep !== undefined && request.flagAnswer !== undefined
      ? { step: flagStep, answer: request.flagAnswer }
      : undefined
  return {
    ...hostCardFacts(resolved, request.card, services),
    ...hostSteps({
      run: { dir: runDir, files: fs },
      main: resolved.main,
      worktree: worktree ?? resolved.cwd,
      adoption: way,
      operation: input => workflowOperation(scriptDir, resolved.cwd, input),
      process: runHostProcess,
      reply,
    }),
    assignCard: (assign: Assignment) =>
      assignWorkflowCard(scriptDir, resolved.cwd, request.card, assign),
    commentOnCard: async ({ card, marker, body }) => {
      await workflowOperation(scriptDir, resolved.cwd, {
        action: 'comment-on-card',
        card,
        data: { marker, body },
      })
    },
    warn: (message: string) => console.log(`  Warning: ${message}`),
  }
}

/** The step of the workflow with this id. */
const stepOf = (resolved: Resolved, id: string) =>
  addressedSteps(resolved.workflow).find(step => step.id === id) ?? { id, kind: 'generic' as const }

/** The engine the settings of a step name. */
const engineIdOf = (opened: Opened, id: string): keyof typeof ENGINES => {
  const named = stepSettings(opened.resolved, opened.effective, stepOf(opened.resolved, id)).engine
  return isEngineId(named) ? named : opened.resolved.engine.engine.id
}

const supportsResume = (engine: keyof typeof ENGINES): boolean =>
  ENGINES[engine].resume !== undefined

function resumeHostOf(
  opened: Opened,
): Pick<WorkflowHost, 'resumeEngineOf' | 'reportContextFallback'> {
  return {
    resumeEngineOf: id => {
      const engine = engineIdOf(opened, id)
      return supportsResume(engine) ? engine : undefined
    },
    reportContextFallback: (step, reason) => console.log(`  ${step}: using handoff — ${reason}`),
  }
}

/** The run's telemetry: the flag over the configuration's `telemetry` key; off when neither says. */
const telemetryOf = (
  config: RunCommandConfig,
  {
    resolved,
    effective,
    telemetryWarned,
  }: Pick<Opened, 'resolved' | 'effective' | 'telemetryWarned'>,
) =>
  (config.telemetry ?? effective?.telemetry) === true
    ? {
        host: 'pair-run' as const,
        settings: (id: string) => stepSettings(resolved, effective, stepOf(resolved, id)),
        ...(!telemetryWarned && {
          warn: (message: string) => console.log(`  Warning: ${message}`),
        }),
      }
    : undefined

/** Which edge of a step an event is: it starts, or it ends ok. */
const whenOf = (state: StepEvent['state']) =>
  state === 'running' ? 'start' : state === 'ok' ? 'end' : undefined

/** True when the card's current board literal is the macrostate or ahead of it. */
const isAtLeast = (current: string | null, macrostate: CardState, mapping: StateMapping) => {
  const held = current === null ? undefined : resolveMacrostate(current, mapping)
  return held !== undefined && MACROSTATES.indexOf(held) >= MACROSTATES.indexOf(macrostate)
}

/** On a board without a Ready column, the current card must satisfy the Definition of Ready. */
async function confirmReadyByDefinition(
  card: string,
  mapping: StateMapping,
  resolved: Resolved,
  { fs, deps }: Services,
): Promise<void> {
  const { cards } = await (deps.workflow?.readSelection ?? readWorkflowCards)(
    { fs, ...resolved },
    { cards: [card] },
  )
  const found = cards.find(one => one.id === card)
  if (found?.error !== undefined) throw new Error(found.error)
  if (found === undefined || found.closed)
    throw new Error(`card ${card} is unavailable for Ready confirmation`)
  if (isAtLeast(found.boardState, 'Ready', mapping)) return
  const verdict = resolveCardReadiness(
    { ...found, boardState: found.boardState ?? undefined },
    mapping,
  )
  if (verdict.readiness === 'draft') throw new Error(verdict.explanation)
}

function boardStateTarget(state: CardState, mapping: StateMapping): string | undefined {
  if (state === 'Ready' && mapping === undefined) return readyBoardState(mapping)
  return mapping?.find(row => row.macrostate === state)?.boardState
}

/** Sets the card's state through the board by the adopted mapping. */
async function setCardState(
  card: string,
  macrostate: CardState,
  resolved: Resolved,
  { fs, deps }: Services,
): Promise<void> {
  const mapping = readStateMapping(fs, resolved.main)
  const literal = boardStateTarget(macrostate, mapping)
  if (macrostate === 'Ready' && literal === undefined)
    return confirmReadyByDefinition(card, mapping, resolved, { fs, deps })
  try {
    if (literal === undefined) throw new Error(`no board state maps to ${macrostate}`)
    const board =
      deps.workflow?.board ??
      ghBoard(fs, locateCycleScripts(fs, resolved.project, resolved.cwd).scriptsDir, resolved.main)
    // The state only moves forward: a step whose state is behind (or equal) sets nothing.
    if (isAtLeast(await board.getState(card), macrostate, mapping)) return
    await board.setState(card, literal)
    console.log(`  Card ${card}: state ${literal}`)
  } catch (error) {
    throw new Error(`card state ${literal ?? macrostate} not set: ${(error as Error).message}`)
  }
}

function cardTransitions({ request, resolved }: Opened, services: Services) {
  return {
    isAtLeastBoardStatus(status: string | null, target: CardState) {
      return isAtLeast(status, target, readStateMapping(services.fs, resolved.main))
    },
    async confirmState(target: CardState) {
      await setCardState(request.card, target, resolved, services)
    },
    async transition(event: StepEvent) {
      const step = stepOf(resolved, event.step)
      if (interactiveOf(step)) return
      const set = cardStateOf(step)
      if (set === undefined || set.when !== whenOf(event.state) || cardStateToConfirm(step)) return
      try {
        await setCardState(request.card, set.state, resolved, services)
      } catch (error) {
        console.log(`  Warning: ${(error as Error).message}`)
      }
    },
  }
}

function describeExhaustion(
  opened: Pick<Opened, 'request' | 'runDir'>,
  outcome: RunOutcome,
  fs: Services['fs'],
) {
  if (outcome.run === 'done' || outcome.run === 'skipped') return undefined
  const { request, runDir } = opened
  const saved = savedWorkflow({ card: request.card, restart: false }, runDir, fs)
  if (!saved) return undefined
  const stopped = stoppedLoop(saved.workflow, saved.state)
  if (stopped?.run !== outcome.run) return undefined
  const { id } = stopped.step
  const last = saved.state.steps[`${id}/${untilStep(stopped.step)}`]
  const summary = saved.state.steps[id]?.summary ?? 'loop exhausted'
  const why = `${summary}; last until: ${last?.state} — ${last?.summary}`
  return { stopped, summary, why }
}

/** The ending of a run parked or failed on an exhausted loop, drawn on the console; undefined otherwise. */
function exhaustedEnding(
  opened: Opened,
  outcome: RunOutcome,
  { sink, fs, verbose }: { sink: ConsoleSink; fs: Services['fs']; verbose: boolean },
): number | undefined {
  const { request, runDir, report } = opened
  const description = describeExhaustion({ request, runDir }, outcome, fs)
  if (!description) return undefined
  const { stopped, summary, why } = description
  const { status, exit } = ENDINGS[stopped.run]
  if (stopped.run === 'parked')
    report?.({
      id: request.card,
      outcome: 'parked',
      reason: why,
      ...trackedCheckpoint(opened, fs, stopped.run),
    })
  sink.event({
    event: 'card-end',
    card: request.card,
    status,
    reason: verbose ? why : summary,
  })
  const flag = stopped.run === 'failed' ? '--restart' : '--more-rounds <n>'
  if (verbose) console.log(`  Run: ${why}. Resume with: ${resumeCommand(request)} ${flag}`)
  return exit
}

function verifyGateRecovery(
  opened: Opened,
  outcome: RunOutcome,
  fs: Services['fs'],
): (() => Promise<boolean>) | undefined {
  const { worktree, request, runDir } = opened
  if (outcome.last?.reason !== 'gate-worktree-mismatch' || worktree === undefined) return undefined
  const state = savedRunState({ card: request.card, restart: false }, runDir, fs)
  const head = state?.latest?.['reviewedHead']
  if (typeof head !== 'string') return undefined
  return async () => (await worktreeMismatch(runHostProcess, worktree, head)) === undefined
}

function readMovedReviewHead(
  opened: Opened,
  fs: FileSystemService,
  previous: { pr: number; head: string },
) {
  const { resolved, request } = opened
  const locate = () => locateCycleScripts(fs, resolved.project, resolved.cwd).scriptsDir
  const platform = approvalPlatform((action, card, data) =>
    workflowOperation(locate, resolved.cwd, { action, card, data }),
  )
  return async () => {
    const target = await platform.target(request.card).catch(() => undefined)
    return target?.pr === previous.pr && target.head !== previous.head ? target.head : undefined
  }
}

async function prepareReviewResume(
  opened: Opened,
  fs: FileSystemService,
  prepare: () => Promise<string>,
) {
  const saved = savedWorkflow(opened.request, opened.runDir, fs)
  const previous = blockedReviewTarget(saved)
  if (!previous || !saved) return undefined
  const head = await readMovedReviewHead(opened, fs, previous)()
  if (!head) return undefined
  const worktree = await prepare()
  await prepareReplayHead(worktree, head)
  await saveReviewHead(fs, opened.runDir, saved.state, head)
  return worktree
}

function verifyReviewRecovery(opened: Opened, outcome: RunOutcome, fs: FileSystemService) {
  if (outcome.last?.kind !== 'review' || outcome.last.state !== 'blocked') return undefined
  const previous = blockedReviewTarget(savedWorkflow(opened.request, opened.runDir, fs))
  if (!previous) return undefined
  const read = readMovedReviewHead(opened, fs, previous)
  return async () => (await read()) !== undefined
}

function trackedCheckpoint(
  opened: Opened,
  fs: FileSystemService,
  outcome: RunOutcome['run'],
  wait = true,
) {
  if (outcome !== 'failed' && outcome !== 'parked') return {}
  const { runDir, resolved } = opened
  const state = { runDir, version: checkpointVersion(fs, runDir) }
  return {
    ...(wait && outcome === 'parked' && opened.watch?.(runDir) === true && { checkpoint: state }),
    observedCheckpoint: { ...state, workflow: resolved.workflow.name },
  }
}

function verifyCreditRecovery(outcome: RunOutcome): BatchOutcome['retryWhen'] {
  if (outcome.last?.reason !== ENGINE_CREDITS_EXHAUSTED) return undefined
  // A bounded, same-step launch checks availability without a separate engine invocation.
  const retryAt = Date.now() + 5 * 60_000
  return async () => Date.now() >= retryAt
}

function reportRunOutcome(
  opened: Opened,
  outcome: RunOutcome,
  fs: Services['fs'],
  verbose?: boolean,
): void {
  if (verbose) reportProcessFaults(outcome.faults)
  if (opened.report === undefined) return
  const retryWhen =
    verifyCreditRecovery(outcome) ??
    verifyGateRecovery(opened, outcome, fs) ??
    verifyReviewRecovery(opened, outcome, fs)
  opened.report({
    id: opened.request.card,
    outcome: outcome.run,
    ...(retryWhen && { retryWhen }),
    ...trackedCheckpoint(opened, fs, outcome.run, retryWhen !== undefined),
    ...(outcome.run === 'skipped' &&
      outcome.last?.reason === 'card-held' && {
        skipReason: outcome.last.reason,
      }),
    ...(outcome.last && { lastStep: outcome.last.step, reason: explain(outcome.last) }),
  })
}

/** The steps, drawn on the run's console: the card line, one line per step outcome, the ending. */
async function runOnConsole(
  config: RunCommandConfig,
  opened: Opened,
  launch: ReturnType<typeof launcher>,
  services: Services,
): Promise<number> {
  const { resolved, request, runDir } = opened
  const sink = createConsoleSink({
    out: process.stdout,
    err: process.stderr,
    mode: config.output ?? 'live',
    color: config.noColor !== true && process.env['NO_COLOR'] === undefined,
    plain: config.verbose !== true,
  })
  const restore = routeConsoleTo(sink)
  try {
    sink.event({ event: 'card-start', card: request.card, title: opened.title })
    const outcome = await runSteps(
      {
        id: 'pair-run',
        files: services.fs,
        style: resolved.engine.engine.skillInvocationStyle,
        isSafeText: isSafePromptText,
        parkInteractive: INTERACTIVE_PARK,
        skillOf: step =>
          stepSkill(resolved, opened.effective, stepOf(resolved, step.id)) ?? step.uses,
        styleOf: id => ENGINES[engineIdOf(opened, id)].skillInvocationStyle,
        launch,
        ...resumeHostOf(opened),
        ...hostKindsOf(opened, services),
        ...cardTransitions(opened, services),
        report: event => {
          if (event.state === 'running')
            sink.event({ event: 'stage', card: request.card, stage: event.step })
          else if (config.verbose) console.log(stepLine(event))
        },
      },
      runDir,
      telemetryOf(config, opened),
    )
    reportRunOutcome(opened, outcome, services.fs, config.verbose)
    const ending = { sink, fs: services.fs, verbose: config.verbose === true }
    return (
      exhaustedEnding(opened, outcome, ending) ?? conclude(outcome, opened, sink, ending.verbose)
    )
  } finally {
    sink.finish()
    restore()
  }
}

/** The options `start` opens the run with. */
function startOptions({ resolved, request }: Opened, replay?: StepReplay) {
  return {
    card: request.card,
    ...(resolved.cardLabels !== undefined && { cardLabels: resolved.cardLabels }),
    restart: request.restart,
    ...(replay !== undefined && { replay }),
    reconfigure: request.reconfigure === true,
    ...(request.moreRounds !== undefined && {
      moreRounds: request.moreRounds,
      requestedBy: process.env['USER'] ?? 'unknown',
    }),
    ...(resolved.configuration && {
      configuration: {
        text: resolved.configuration.text,
        ...(resolved.configuration.override !== undefined && {
          override: resolved.configuration.override,
        }),
      },
    }),
  }
}

/** The exit code of a run that has nothing to launch, with its message; undefined when steps remain. */
function stopOf(status: string, request: Opened['request'], verbose: boolean): number | undefined {
  if (status === 'parked') {
    console.log(
      verbose
        ? `  Run: loop reached max — resume with: ${resumeCommand(request)} --more-rounds <n>`
        : '  Run: awaiting-human — grant more rounds with --more-rounds <n>.',
    )
    return 0
  }
  if (status === 'failed') {
    console.log('  Run: loop exhausted and failed. Pass --restart to start over.')
    return 1
  }
  if (status === 'complete') {
    console.log('  Run: already complete — nothing to do. Pass --restart to start over.')
    return 0
  }
  return undefined
}

function parkedApproval(opened: Opened, fs: FileSystemService): string | undefined {
  if (opened.request.flagAnswer === undefined) return undefined
  const saved = savedWorkflow(opened.request, opened.runDir, fs)
  if (saved === undefined) throw new Error('No parked workflow for this card')
  const parked = stoppedApproval(saved.workflow, saved.state)
  if (parked === undefined) throw new Error('The workflow must be parked at one approval step')
  return parked
}

function workflowReplay({ request, runDir, resolved }: Opened, fs: FileSystemService) {
  const locate = () => locateCycleScripts(fs, resolved.project, resolved.cwd).scriptsDir
  return refreshReplayInputs(savedWorkflow(request, runDir, fs), (action, card, data) =>
    workflowOperation(locate, resolved.cwd, { action, card, data }),
  )
}

function recordIncludeSources(
  fs: FileSystemService,
  runDir: string,
  sources: Readonly<Record<string, string>>,
  status: string,
): void {
  const sourcesFile = join(runDir, 'sources.json')
  if (status === 'started') {
    fs.writeFileSync(sourcesFile, JSON.stringify(sources, null, 2))
  } else if (fs.existsSync(sourcesFile)) {
    const frozen = JSON.parse(fs.readFileSync(sourcesFile)) as Record<string, string>
    if (JSON.stringify(frozen) !== JSON.stringify(sources)) {
      console.log('  Warning: included workflow sources changed since this run started.')
    }
  }
}

function reportStopped(
  opened: Opened,
  status: string,
  fs: FileSystemService,
  verbose: boolean,
): number | undefined {
  const stopped = stopOf(status, opened.request, verbose)
  if (stopped === undefined) return undefined
  opened.report?.({
    id: opened.request.card,
    outcome: status === 'complete' ? 'skipped' : status === 'parked' ? 'parked' : 'failed',
    reason: status === 'complete' ? 'workflow already complete' : 'loop exhausted',
    ...trackedCheckpoint(opened, fs, status === 'parked' ? 'parked' : 'done'),
  })
  return stopped
}

async function finishClosure(
  opened: Opened,
  fs: FileSystemService,
  config: RunCommandConfig,
): Promise<number> {
  const { resolved, runDir } = opened
  const step = await closureStep(opened, fs)
  if (!step) throw new Error('The closed card no longer has a resumable merge')
  const locate = () => locateCycleScripts(fs, resolved.project, resolved.cwd).scriptsDir
  const finish = workflowMerge(
    (action, card, data) => workflowOperation(locate, resolved.cwd, { action, card, data }),
    resolved.main,
    true,
  )
  const result = await record({ dir: runDir, files: fs }, step.id, await finish(step), {
    host: 'pair-run',
  })
  await restoreStoppedFaults(
    { files: fs, dir: runDir },
    result.status === 'ok' ? 'complete' : 'failed',
    config,
    resolved,
  )
  console.log(`  Run: ${result.summary}`)
  return result.status === 'ok' ? 0 : 1
}

async function startOnConsole(
  opened: Opened,
  fs: FileSystemService,
  replay: StepReplay | undefined,
  checkResume: NonNullable<StartOptions['checkResume']>,
) {
  const { resolved, runDir } = opened
  const started = await start({ files: fs, dir: runDir }, resolved.source, {
    ...startOptions(opened, replay),
    checkResume,
  })
  recordIncludeSources(fs, runDir, resolved.sources, started.status)
  started.warnings.forEach(warning => console.log(`  Warning: ${warning}`))
  if (started.telemetryWarning !== undefined) console.log(`  Warning: ${started.telemetryWarning}`)
  return started
}

function workflowWorktree({ resolved, request, title }: Opened, { fs, deps }: Services) {
  return (deps.workflow?.prepareWorktree ?? cycleWorktree)({
    fs,
    project: resolved.project,
    cwd: resolved.cwd,
    main: resolved.main,
    card: request.card,
    title,
  })
}

async function prepareWorkflowStart(
  opened: Opened,
  services: Services,
  replay: Awaited<ReturnType<typeof workflowReplay>>,
) {
  const { resolved, runDir } = opened
  const { fs } = services
  const precheck = needsExecutionSkillCheck(opened, fs)
  let prepared: string | undefined
  const prepare = async () => (prepared ??= await workflowWorktree(opened, services))
  if (replay !== undefined) await prepareReplayHead(await prepare(), replay.inputs.head)
  else await prepareReviewResume(opened, fs, prepare)
  if (precheck && !checkConfiguredSkills(fs, resolved, await prepare())) return undefined

  const refused = new Error('workflow-skill-validation')
  const started = await startOnConsole(opened, fs, replay, async (reopened, workflow) => {
    if (precheck) return
    const worktree = await prepare()
    const steps = workflow.steps.filter(step => !stepSettled(step, reopened.steps[step.id]?.state))
    const errors = checkWorkflowSkills(
      { ...workflow, steps },
      workflowSkillContext(fs, resolved.project, worktree, {
        configuration: effectiveConfiguration({ files: fs, dir: runDir }),
        engine: resolved.engine.engine.id,
      }),
    )
    reportValidation({ errors, warnings: [] })
    if (errors.length > 0) throw refused
  }).catch((error: unknown) => {
    if (error !== refused) throw error
    return undefined
  })
  return started === undefined ? undefined : { prepared, started }
}

/** The run itself, under the lock: start or resume, the worktree, then the steps. */
async function drive(
  config: RunCommandConfig,
  opened: Opened,
  services: Services,
): Promise<number> {
  const { resolved, runDir } = opened
  const { fs } = services
  if (opened.closureOnly) return finishClosure(opened, fs, config)
  const flagStep = parkedApproval(opened, fs)
  const replay = await workflowReplay(opened, fs)
  const preparation = await prepareWorkflowStart(opened, services, replay)
  if (preparation === undefined) return 1
  const { prepared, started } = preparation
  const effective = effectiveConfiguration({ files: fs, dir: runDir })
  prepareSettings(config, opened, services, effective)
  const stopped = reportStopped(opened, started.status, fs, config.verbose === true)
  if (stopped !== undefined) {
    await restoreStoppedFaults({ files: fs, dir: runDir }, started.status, config, resolved)
    return stopped
  }
  const worktree = prepared ?? (await workflowWorktree(opened, services))
  const execution = {
    ...resolved,
    defaultSkill: workflowDefaultSkill(fs, resolved.project, worktree),
  }
  logWorktree(config, worktree)
  if (config.verbose) console.log(`  Run dir: ${runDir} (${started.status})`)
  return runOnConsole(
    config,
    {
      ...opened,
      resolved: execution,
      effective,
      worktree,
      telemetryWarned: started.telemetryWarning !== undefined,
      ...(flagStep === undefined ? {} : { flagStep }),
    },
    launcher({ config, resolved, services, worktree, runDir, effective }),
    services,
  )
}

function logWorktree(config: RunCommandConfig, worktree: string) {
  if (config.verbose) console.log(`  Worktree: ${worktree}`)
}

function prepareSettings(
  config: RunCommandConfig,
  { resolved, runDir }: Opened,
  { fs, deps }: Services,
  effective: Configuration | undefined,
) {
  if (config.verbose) printSettings(resolved, effective)
  probeUnchecked(
    resolved,
    effective,
    runDir,
    deps.workflow?.engineAvailable ?? createExecutableProbe(fs),
  )
}

function usesCliEngine(workflow: Workflow): boolean {
  return addressedSteps(workflow).some(step => step.kind !== 'loop' && !interactiveOf(step))
}

/** Engines preflight did not probe on a resume: the run's own when no configuration was frozen, the frozen copy's when none resolved now. */
function probeUnchecked(
  resolved: Resolved,
  effective: Configuration | undefined,
  runDir: string,
  probe: ExecutableProbe,
): void {
  if (effective === undefined) {
    if (resolved.configuration !== undefined && usesCliEngine(resolved.workflow))
      assertEngineAvailable(resolved.engine, probe)
    return
  }
  if (resolved.configuration !== undefined) return
  const { errors } = checkAgainstEngines(effective, {
    file: join(runDir, 'configuration.yaml'),
    facts: engineFacts(resolved.project, probe),
    steps: addressedSteps(resolved.workflow),
    aliases: resolved.workflow.aliases,
  })
  if (errors.length > 0) throw new Error(errors.map(formatError).join('\n'))
}

const describeAssignment = (assignment?: ResolvedAssignment): string =>
  assignment === undefined ? '' : ` assign=${assignment.value} (${assignment.source})`

function printResumeWarnings(resolved: Resolved, effective: Configuration | undefined): void {
  const warnings = resumeEngineWarnings(resolved.workflow, {
    loopMax: id => effective?.steps?.[id]?.max,
    engineFor: id => stepSettings(resolved, effective, stepOf(resolved, id)).engine,
    supports: engine => isEngineId(engine) && supportsResume(engine),
  })
  warnings.forEach(warning => console.log(`  Warning: ${formatError(warning)}`))
}

/** What every step launches with and where each value came from; or that no configuration applies. */
function printSettings(resolved: Resolved, effective: Configuration | undefined): void {
  printResumeWarnings(resolved, effective)
  if (effective === undefined) {
    const { id } = resolved.engine.engine
    console.log(`  Configuration: none applies — engine ${id}, its default model`)
  } else {
    console.log(
      `  Configuration: ${effective.name}${resolved.configuration ? ` — ${resolved.configuration.source}` : ' — frozen copy'}`,
    )
  }
  addressedSteps(resolved.workflow)
    .filter(step => step.kind !== 'loop')
    .forEach(step => {
      const assignment = describeAssignment(assignmentFor(resolved.workflow, step, effective))
      const settings =
        effective &&
        describeSettings(step.id, settingsFor(effective, step, resolved.workflow.aliases))
      if (settings || assignment) console.log(`    ${settings ?? `${step.id}:`}${assignment}`)
    })
}

function printPlan(workflow: Workflow): void {
  workflow.steps.forEach((step, index) =>
    console.log(
      `  ${String(index + 1)}. ${step.id} — ${step.kind}${step.skill ? ` (${step.skill})` : ''}`,
    ),
  )
}

async function closureStep(
  opened: Omit<Opened, 'title'>,
  fs: FileSystemService,
): Promise<StepLaunch | undefined> {
  const saved = savedWorkflow(opened.request, opened.runDir, fs)
  if (saved === undefined) return undefined
  const step = pendingMergeClosure(saved.workflow, saved.state)
  if (!step) return undefined
  const { pr, head } = step.inputs
  const { resolved, request } = opened
  const scriptDir = () => locateCycleScripts(fs, resolved.project, resolved.cwd).scriptsDir
  const merged = await workflowOperation(scriptDir, resolved.cwd, {
    action: 'merge-resume',
    card: request.card,
    data: { pr, head },
  })
  return merged === true ? step : undefined
}

/** Resolve the card and allow a closed-card resume only to finish a confirmed merge. */
async function preflight(opened: Omit<Opened, 'title'>, services: Services): Promise<Opened> {
  const { resolved, request } = opened
  const { card } = request
  const readCard =
    services.deps.workflow?.readCard ??
    ((id, cwd) =>
      readRunnableCard(id, cwd, locateCycleScripts(services.fs, resolved.project, cwd).scriptsDir))
  const read = await readCard(card, resolved.cwd)
  if (read === 'missing')
    throw new Error(
      `card-not-found: card ${card} cannot be read from the tracker; nothing was launched.`,
    )
  if (read === 'closed') {
    if (await closureStep(opened, services.fs))
      return { ...opened, title: `Card ${card}: finish post-merge closure`, closureOnly: true }
    throw new Error(`card-closed: card ${card} is closed; nothing was launched.`)
  }
  if (resolved.configuration === undefined && usesCliEngine(resolved.workflow))
    assertEngineAvailable(
      resolved.engine,
      services.deps.workflow?.engineAvailable ?? createExecutableProbe(services.fs),
    )
  return { ...opened, title: read.title }
}

function approvalQuestion(step: ReturnType<typeof addressedSteps>[number]): string {
  return step.kind === 'approval'
    ? ` question=${JSON.stringify(step.with?.['question'] ?? '(approval required)')}`
    : ''
}

function dryRunExecution(
  resolved: Resolved,
  step: ReturnType<typeof addressedSteps>[number],
): string {
  const host = step.kind === 'loop' || kindByName[step.kind].host === true
  const settings = host
    ? undefined
    : stepSettings(resolved, resolved.configuration?.configuration, step)
  return settings
    ? ` engine=${settings.engine} model=${settings.model ?? '(engine default)'}${settings.effort ? ` effort=${settings.effort}` : ''}`
    : ' host'
}

function dryRunExhaustion(step: ReturnType<typeof addressedSteps>[number]): string {
  if (step.kind !== 'loop') return ''
  const action = escalationAction(step.escalate?.exhausted)
  if (action !== undefined) return ` exhausted=${action}`
  const onMax = untilOnMax(step)
  return ` on-max=${onMax}${onMax === 'escalate' ? ' (human escalation)' : ' (fails)'}`
}

type BatchCard = {
  card: WorkflowCard
  report: (outcome: BatchOutcome) => void
  releases: Set<() => void>
  watch?: (runDir: string) => boolean
}

type WorkflowRunRequest = RunWorkflowRequest & {
  readonly selectionFlags?: Filter
  readonly routedCard?: WorkflowCard
}

function printWorkflowPreview(resolved: Resolved): number {
  printResumeWarnings(resolved, resolved.configuration?.configuration)
  if (resolved.cardLabels !== undefined && resolved.configuration !== undefined) {
    const { configuration, source } = resolved.configuration
    console.log(`  Configuration: ${configuration.name} — ${source}`)
  }
  addressedSteps(resolved.workflow).forEach(step => {
    const host = step.kind === 'loop' || kindByName[step.kind].host === true
    const skill = host
      ? undefined
      : stepSkill(resolved, resolved.configuration?.configuration, step)
    const assignment =
      step.kind === 'loop'
        ? ''
        : describeAssignment(
            assignmentFor(resolved.workflow, step, resolved.configuration?.configuration),
          )
    console.log(
      `  ${step.id}: ${step.kind}${skill ? ` skill=${skill}` : ''}${dryRunExecution(resolved, step)}${assignment}${dryRunExhaustion(step)}${step.when ? ` when=${JSON.stringify(step.when)}` : ''}${approvalQuestion(step)}`,
    )
  })
  console.log('  Dry run: the workflow is valid; nothing was launched.')
  return 0
}

function configuredSelection(resolved: Resolved, selectionFlags: Filter = {}) {
  const workflow = resolved.workflow.select
  const configuration = resolved.configuration?.configuration.select
  return (configuration?.filter ?? workflow?.filter) === undefined &&
    Object.keys(selectionFlags).length === 0
    ? undefined
    : effectiveSelection(workflow, configuration, selectionFlags)
}

type ReadSelectionCard = () => Promise<WorkflowCard | undefined>
type CardSource = { read: ReadSelectionCard; batch: BatchCard | undefined }

function selectionCardReader(
  resolved: Resolved,
  card: string,
  { fs, deps }: Services,
): ReadSelectionCard {
  let reading: ReturnType<ReadSelectionCard> | undefined
  return () =>
    (reading ??= (deps.workflow?.readSelection ?? readWorkflowCards)(
      { fs, ...resolved },
      { cards: [card] },
    ).then(({ cards }) => cards[0]))
}

async function readTierLabels(
  card: string,
  read: () => Promise<Pick<WorkflowCard, 'labels' | 'error'> | undefined>,
): Promise<readonly string[]> {
  try {
    const found = await read()
    if (found === undefined) throw new Error('card facts unavailable')
    if (found.error !== undefined) throw new Error(found.error)
    return found.labels
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.log(
      `  Warning: could not read labels for card ${card}: ${reason}. Using the fallback configuration.`,
    )
    return []
  }
}

async function runTierLabels(
  resolved: Resolved,
  request: WorkflowRunRequest,
  { fs, deps }: Services,
  { read, batch }: CardSource,
): Promise<readonly string[] | undefined> {
  if (!usesTierLabels(resolved, request)) return undefined
  // An explicit card's labels are usable without resolving the board's status mapping.
  const readLabels = deps.workflow?.readSelection
    ? read
    : () => readWorkflowCard({ fs, ...resolved }, request.card)
  return (
    frozenTierLabels(resolved, request, fs) ??
    (batch?.card ?? request.routedCard)?.labels ??
    (await readTierLabels(request.card, readLabels))
  )
}

async function acceptsCard(
  resolved: Resolved,
  request: WorkflowRunRequest,
  { runDir, fs, read }: { runDir: string; fs: FileSystemService; read: ReadSelectionCard },
): Promise<boolean> {
  const selection = configuredSelection(resolved, request.selectionFlags)
  if (selection === undefined) return true
  const found = await read()
  if (found === undefined) return false
  const error = found.error ?? selectionBoardError(found, selection)
  if (error !== undefined) throw new Error(error)
  const run = request.restart
    ? undefined
    : { files: fs, dir: runDir, workflow: resolved.workflow.name, main: resolved.main }
  return matchesWorkflowCard(found, selection.accepts, run)
}

function restoreStoppedFaults(
  run: RunDirectory,
  status: Started['status'],
  config: RunCommandConfig,
  resolved: Resolved,
) {
  if (config.verbose) reportProcessFaults(faultsOf(run))
  const options = telemetryOf(config, { resolved, effective: effectiveConfiguration(run) })
  return recoverTerminalFaults(status, options && telemetryWriter(observeRun(run), options))
}

/** Completed runs keep their outcome if optional telemetry needs a later retry. */
export async function migrateCompletedRunTelemetry(
  run: RunDirectory,
  config: RunCommandConfig,
  resolved: Resolved,
  card: string,
): Promise<void> {
  try {
    const lock = acquireRunLock(run.dir)
    if (lock.kind !== 'acquired') return
    try {
      if (!completedRun(run, { card, workflow: resolved.workflow.name })) return
      if (!hasLegacyRunTelemetry(run) && faultsOf(run).length === 0) return
      const warning = await migrateRunTelemetry(run)
      if (warning !== undefined) console.log(`  Warning: ${warning}`)
      await restoreStoppedFaults(run, 'complete', config, resolved)
    } finally {
      lock.release()
    }
  } catch (error) {
    console.log(`  Warning: telemetry migration could not acquire the run lock: ${String(error)}`)
  }
}

export async function handleWorkflowRun(
  config: RunCommandConfig,
  request: WorkflowRunRequest,
  services: Services,
  batch?: BatchCard,
): Promise<number> {
  const definition = resolveWorkflowDefinition(config, request, services)
  if (definition === undefined) return 1
  const card = { read: selectionCardReader(definition, request.card, services), batch }
  const cardLabels = await runTierLabels(definition, request, services, card)
  const resolved = configureWorkflowRun(config, request, services, { ...definition, cardLabels })
  if (resolved === undefined) return 1
  if (config.verbose || config.dryRun) printPlan(resolved.workflow)
  if (config.dryRun) return printWorkflowPreview(resolved)
  const granted = await grantToWatchingBatch(resolved, request, services.fs)
  if (granted !== undefined) return granted
  const opened = await openCard({ config, resolved }, request, services, card)
  return opened === undefined ? 0 : runWithCardLock(config, opened, services, batch?.releases)
}

async function openCard(
  { config, resolved }: { config: RunCommandConfig; resolved: Resolved },
  request: WorkflowRunRequest,
  services: Services,
  { read, batch }: CardSource,
): Promise<Opened | undefined> {
  const runDir = workflowRunDir(resolved, request)
  const run = { files: services.fs, dir: runDir }
  if (
    batch === undefined &&
    !request.restart &&
    request.flagAnswer === undefined &&
    completedRun(run, { workflow: resolved.workflow.name, card: request.card })
  ) {
    await migrateCompletedRunTelemetry(run, config, resolved, request.card)
    console.log('  Run: already complete — nothing to do. Pass --restart to start over.')
    return undefined
  }
  if (
    batch === undefined &&
    !(await acceptsCard(resolved, request, { runDir, fs: services.fs, read }))
  ) {
    console.log(`  #${request.card}: not-applicable — selection filter`)
    return undefined
  }
  const opened = { resolved, request, runDir }
  return batch === undefined
    ? preflight(opened, services)
    : {
        ...opened,
        title: batch.card.title,
        report: batch.report,
        ...(batch.watch && { watch: batch.watch }),
      }
}

async function grantToWatchingBatch(
  resolved: Resolved,
  request: WorkflowRunRequest,
  fs: FileSystemService,
): Promise<number | undefined> {
  if (request.moreRounds === undefined || request.restart) return undefined
  const runDir = workflowRunDir(resolved, request)
  const waiting = batchWaitDirectory(runDir)
  if (!fs.existsSync(waiting)) return undefined
  const owner = acquireRunLock(waiting)
  if (owner.kind === 'acquired') {
    owner.release()
    return undefined
  }
  const lock = acquireRunLock(runDir)
  if (lock.kind !== 'acquired')
    throw new Error('run-locked: retry the round grant once the checkpoint is parked')
  try {
    await start(
      { files: fs, dir: runDir },
      resolved.source,
      startOptions({ resolved, request, runDir, title: '' }),
    )
    console.log(`  Round grant saved for #${request.card}. The active batch will resume it.`)
    return 0
  } finally {
    lock.release()
  }
}

async function runWithCardLock(
  config: RunCommandConfig,
  opened: Opened,
  services: Services,
  releases?: Set<() => void>,
): Promise<number> {
  const { resolved, request } = opened
  const cardLock = (services.deps.acquireLock ?? acquireCardLock)({
    workingArea: projectWorkingArea(services.fs, resolved.cwd, resolved.main, resolved.project),
    card: request.card,
  })
  if (cardLock.kind !== 'acquired') {
    opened.report?.({ id: request.card, outcome: 'parked', reason: 'card already locked' })
    console.log(`  card-locked: ${cardLock.path}; nothing was launched.`)
    return 0
  }
  try {
    return await runLocked(config, opened, services, {
      releaseCard: cardLock.lock.release,
      releases,
    })
  } finally {
    cardLock.lock.release()
  }
}

async function runLocked(
  config: RunCommandConfig,
  opened: Opened,
  services: Services,
  { releaseCard, releases }: { releaseCard: () => void; releases: Set<() => void> | undefined },
): Promise<number> {
  const { runDir } = opened
  services.fs.mkdirSync(runDir, { recursive: true })
  const lock = acquireRunLock(runDir)
  if (lock.kind === 'run-locked') {
    const holder = lock.pid === undefined ? 'another process' : `pid ${String(lock.pid)}`
    console.error(
      `  run-locked: ${holder} on ${lock.host ?? 'this host'} is driving ${runDir}; nothing was launched.`,
    )
    return 1
  }
  const release = () => {
    lock.release()
    releaseCard()
  }
  const run = () => drive(config, opened, services)
  releases?.add(release)
  try {
    return await (releases === undefined ? whileInterruptible(release, run) : run())
  } finally {
    releases?.delete(release)
    release()
  }
}
