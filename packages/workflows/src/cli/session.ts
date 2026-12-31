import {
  alignmentFacts,
  matchesAlignmentTarget,
  validAlignment,
  type AlignmentFacts,
} from './alignment'
import { createHash } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import {
  configurationText,
  hasConfigurationTiers,
  type Configuration,
  type WorkflowsConfig,
} from '../configuration'
import { buildMessage, checkAgentResult, UnsafeMessageError } from '../dispatch'
import {
  FROZEN_WORKFLOW,
  STATE_FILE,
  completedRun,
  effectiveConfiguration,
  frozenWorkflow,
  pendingBoardStatus,
  pendingMergeClosure,
  record,
  recordContextFallback,
  requireState,
  stepSettled,
  writeAtomic,
  type RunDirectory,
  type RunState,
  type StepLaunch,
  type RunStateFile,
} from '../engine'
import { addressedSteps, CARD_STATES, type CardState, type Step, type Workflow } from '../grammar'
import {
  advanceStep,
  endStep,
  flushOutcomes,
  observeRun,
  recoverTerminalFaults,
  runStep,
  settleAgentStep,
  startStep,
  stepInputFailure,
  telemetryWriter,
  type StepEvent,
  type WorkflowHost,
} from '../host'
import { skillForStep, kindByName, kindOf, stepKind } from '../kinds'
import { effectiveSelection, type CardFacts } from '../select'
import { reopenRun, type Usage } from '../telemetry'
import { prepareReplayHead } from '../worktree'
import { runHostProcess } from '../worktree/host-process'
import { sessionBoardMacrostate, sessionCardStatus, sessionWorktree } from '../worktree/session'
import { acquireCardLock } from './card-lock'
import { startHostedRun } from './host-steps'
import { withSessionLease, type SessionApproval, type SessionLease } from './run-lock'
import { sessionHost, sessionHostOperation } from './session-host'
import { approvalQuestion, type ApprovalTarget } from './workflow-approval'
import { workflowResumeWarnings } from './workflow-diagnostics'
import {
  readWorkflowCard,
  type HostOperation,
  type Operation,
  type WorkflowCard,
} from './workflow-facts'
import { workflowMerge } from './workflow-merge'
import { refreshReplayInputs } from './workflow-replay'
import { loadSessionProjectConfig, readMessage, readText, sessionFiles } from './session-files'
import { resolveWorkingPathOverride } from './working-area'
import {
  checkSessionWorkflowSkills,
  checkWorkflowConfiguration,
  controlStateScript,
  workflowScripts,
  effectiveSettings,
  isSafeText,
  readAdoption,
  sessionDefaultSkill,
  sessionInteractiveOf,
  sessionProjectSettings,
  workflowConfiguration,
  workflowDefinition,
  workflowName,
  workflowSummary,
  type Project,
} from './session-project'

export function sessionRun(main: string, runId: string): RunDirectory {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(runId) || runId.includes('..'))
    throw new Error(`run-id-invalid: ${runId}`)
  return {
    dir: join(main, '.pair/working/runs', runId),
    files: sessionFiles,
    telemetryRoot: join(sessionWorkingArea(main), 'telemetry'),
  }
}

const sessionWorkingArea = (main: string) =>
  resolve(main, resolveWorkingPathOverride(loadSessionProjectConfig(main)))

type Wrapper = { host?: 'claude-workflow' | undefined }
type StartInput = Wrapper & {
  workflow: string
  card: string
  engine: string
  config?: string | undefined
  restart?: boolean | undefined
}
type OpenInput = (Wrapper & { runId: string; engine: string }) | StartInput
type Definition = ReturnType<typeof workflowDefinition>

function atWorktree(project: Project, worktree: string | undefined): Project {
  return { ...project, cwd: worktree ?? project.cwd }
}

function startCoordinates(project: Project, input: StartInput) {
  const { card } = input
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(card) || card.includes('..'))
    throw new Error(`card-invalid: ${card}`)
  const runId = `${workflowName(input.workflow)}-${card}`
  const run = sessionRun(project.main, runId)
  if (!input.restart && run.files.existsSync(join(run.dir, STATE_FILE))) return { runId }
  const definition = workflowDefinition(project, input.workflow, input.engine)
  return { runId: `${definition.workflow.name}-${card}`, definition }
}

function prepareSessionWorktree(
  project: Project,
  scripts: string,
  card: string,
  view: WorkflowCard,
) {
  return sessionWorktree(scripts, {
    main: project.main,
    story: card,
    title() {
      const { title } = view
      if (title === null) throw new Error(`card-unreadable: ${card} has no title`)
      return title
    },
    adoption: readAdoption(project),
  })
}

async function checkSelection(
  project: Project,
  operation: HostOperation,
  view: WorkflowCard,
  {
    workflow,
    configuration,
    run,
  }: { workflow: Workflow; configuration: Configuration | undefined; run?: RunDirectory },
) {
  const filter = configuration?.select?.filter ?? workflow.select?.filter
  if (filter === undefined) return
  const facts =
    filter.assignee === undefined ? view : await readWorkflowCard(operation, view.id, true)
  const selection = effectiveSelection(workflow.select, configuration?.select)
  const accepts = selection.needsStatus(facts)
    ? acceptsBoardStatus(project, facts, selection.accepts, { run, workflow: workflow.name })
    : selection.accepts(facts)
  if (!accepts)
    throw new Error(`not-applicable: card ${view.id} does not match the selection filter`)
}

// #830: an unfinished run resumes whatever the card's status; the status filter only picks new cards.
function withoutStatus<T extends { select?: { filter?: object } }>(subject: T): T {
  const { select } = subject
  if (select?.filter === undefined) return subject
  return { ...subject, select: { ...select, filter: { ...select.filter, status: undefined } } }
}

function checkResumeSelection(
  project: Project,
  operation: HostOperation,
  view: WorkflowCard,
  subject: Parameters<typeof checkSelection>[3],
) {
  const { workflow, configuration } = subject
  return checkSelection(project, operation, view, {
    ...subject,
    workflow: withoutStatus(workflow),
    configuration: configuration && withoutStatus(configuration),
  })
}

function acceptsBoardStatus(
  project: Project,
  facts: WorkflowCard,
  accepts: (facts: CardFacts) => boolean,
  saved: { run: RunDirectory | undefined; workflow: string },
): boolean {
  if (facts.boardError !== undefined) throw new Error(facts.boardError)
  const { main } = project
  const authority = controlStateScript(project)
  const status = sessionCardStatus(authority, main, facts)
  if (status !== null && accepts({ ...facts, status })) return true
  const previous = pendingSelectionStatus(authority, main, { ...facts, status }, saved)
  return previous != null && accepts({ ...facts, status: previous })
}

function pendingSelectionStatus(
  authority: string,
  main: string,
  view: WorkflowCard & { status: CardState | null },
  { run, workflow }: { run: RunDirectory | undefined; workflow: string },
) {
  const { status, boardState } = view
  if (
    run === undefined ||
    status === null ||
    CARD_STATES.indexOf(status) < CARD_STATES.indexOf('Ready')
  )
    return
  // As in the CLI, the DoR can resolve to Ready while the board still reads Draft.
  const draft =
    status === 'Ready' &&
    boardState !== null &&
    sessionBoardMacrostate(authority, main, boardState) === 'Draft'
      ? boardState
      : undefined
  const previous = pendingBoardStatus(run, { card: view.id, workflow }, draft)
  return previous === undefined ? undefined : sessionBoardMacrostate(authority, main, previous)
}

async function freshSessionCard(
  project: Project,
  scripts: string,
  { card, engine, config }: StartInput,
  workflow: string,
) {
  const settings = sessionProjectSettings(project)
  const workflows = settings['workflows'] as WorkflowsConfig | undefined
  const needsLabels = config === undefined && hasConfigurationTiers(workflows, workflow)
  const select = (labels: readonly string[]) =>
    workflowConfiguration(project, { workflow, engine, flag: config, labels }, settings)
  const initial = needsLabels ? undefined : select([])
  const view = await readWorkflowCard(
    sessionHostOperation(project.main, () => scripts, initial?.configuration),
    card,
  )
  if (view.closed) throw new Error(`card-closed: ${card}`)
  return { view, selected: needsLabels ? select(view.labels) : initial }
}

async function startFresh(
  project: Project,
  run: RunDirectory,
  input: StartInput,
  definition: Definition,
) {
  const scripts = workflowScripts(project)
  const { card } = input
  const { view, selected } = await freshSessionCard(
    project,
    scripts,
    input,
    definition.workflow.name,
  )
  // The session engine describes this host. Other engines are handled at the step boundary.
  const configWarnings = checkWorkflowConfiguration(definition.workflow, selected)
  const resumeWarnings = workflowResumeWarnings(
    definition.workflow,
    selected?.configuration,
    input.engine,
  )
  await checkSelection(
    project,
    sessionHostOperation(project.main, () => scripts, selected?.configuration),
    view,
    { workflow: definition.workflow, configuration: selected?.configuration },
  )
  const worktree = await prepareSessionWorktree(project, scripts, card, view)
  checkSessionWorkflowSkills(atWorktree(project, worktree), definition.workflow, {
    configuration: selected?.configuration,
    engine: input.engine,
    checkSkills: definition.checkSkills,
  })
  const started = await startHostedRun(run, definition.source, {
    card,
    ...(input.restart && { restart: true }),
    ...(selected !== undefined && {
      configuration: { text: configurationText(selected.configuration) },
      cardLabels: selected.cardLabels,
    }),
  })
  const digests = JSON.stringify(definition.digests, null, 2)
  await writeAtomic(run.files, join(run.dir, 'sources.json'), digests)
  return {
    ...started,
    warnings: [...definition.warnings, ...configWarnings, ...resumeWarnings, ...started.warnings],
    card,
    worktree,
  }
}

async function resumeSaved(
  project: Project,
  run: RunDirectory,
  input: OpenInput,
  definition: Definition | undefined,
) {
  const state = requireState(run)
  const { card } = state
  const workflow = state.workflow.name
  const expected = definition?.workflow.name
  if (
    'card' in input &&
    (input.card !== card || (expected ?? workflowName(input.workflow)) !== workflow)
  )
    throw new Error(
      `run-mismatch: ${basename(run.dir)} belongs to workflow ${workflow} on card ${card}`,
    )
  const file = join(run.dir, FROZEN_WORKFLOW)
  const source = { file, text: readText(file) }
  const configuration = effectiveConfiguration(run)
  if (completedRun(run, { card, workflow }))
    return { ...(await startHostedRun(run, source, { card })), card, worktree: undefined }
  const scripts = workflowScripts(project)
  const invoke = sessionHostOperation(project.main, () => scripts, configuration)
  const view = await readWorkflowCard(invoke, card)
  const saved = frozenWorkflow(run)
  const operation: Operation = (action, card, data) => invoke({ action, card, data })
  if (view.closed)
    return closeSession(project.main, run, { state, saved, host: input.host }, operation)
  await checkResumeSelection(project, invoke, view, { workflow: saved, configuration, run })
  const replay = await refreshReplayInputs({ workflow: saved, state }, operation)
  const worktree = await prepareSessionWorktree(project, scripts, card, view)
  if (replay) await prepareReplayHead(worktree, replay.inputs.head, runHostProcess)
  const resumed = await startHostedRun(run, source, {
    card,
    ...(replay && { replay }),
    checkResume(reopened) {
      const steps = saved.steps.filter(step => !stepSettled(step, reopened.steps[step.id]?.state))
      checkSessionWorkflowSkills(
        atWorktree(project, worktree),
        { ...saved, steps },
        {
          configuration,
          engine: input.engine,
        },
      )
    },
  })
  return { ...resumed, card, worktree }
}

type Closure = { state: RunStateFile; saved: Workflow } & Wrapper

async function closeSession(
  main: string,
  run: RunDirectory,
  { state, saved, host }: Closure,
  operation: Operation,
) {
  const { card } = state
  const step = pendingMergeClosure(saved, state)
  if (
    step === undefined ||
    (await operation('merge-resume', card, {
      pr: step.inputs['pr'],
      head: step.inputs['head'],
    })) !== true
  )
    throw new Error(`card-closed: ${card}`)
  const finish = workflowMerge(operation, main, { workflow: saved, closureOnly: true })
  const result = await record(run, step.id, await finish(step), { host: host ?? 'session' })
  return {
    card,
    status: result.status === 'ok' ? ('complete' as const) : ('failed' as const),
    warnings: [result.summary],
    worktree: undefined,
    telemetryWarning: undefined,
  }
}

function withCardSessionLease<T>(
  main: string,
  run: RunDirectory,
  input: { engine: string; card?: string; host?: 'claude-workflow' } | { token: string },
  command: Parameters<typeof withSessionLease<T>>[2],
): Promise<T> {
  const workingArea = sessionWorkingArea(main)
  return withSessionLease(run.dir, input, async lease => {
    const card = ('card' in input && input.card) || requireState(run).card
    const outcome = acquireCardLock({
      workingArea,
      card,
      session: { runId: basename(run.dir), token: lease.token, runDirectory: run.dir },
    })
    if (outcome.kind === 'held') throw new Error(`card-locked: ${outcome.path}`)
    try {
      const result = await command(lease)
      if (result.stop) outcome.lock.release()
      return result
    } catch (error) {
      if ('engine' in input) outcome.lock.release()
      throw error
    }
  })
}

export async function openSession(project: Project, input: OpenInput) {
  const { runId, definition } =
    'card' in input
      ? startCoordinates(project, input)
      : { runId: input.runId, definition: undefined }
  const run = sessionRun(project.main, runId)
  const hasState = () => run.files.existsSync(join(run.dir, STATE_FILE))
  if ('card' in input) await run.files.mkdir(run.dir, { recursive: true })
  else if (!hasState()) throw new Error(`run-not-found: ${runId}`)

  return withCardSessionLease(
    project.main,
    run,
    {
      engine: input.engine,
      ...(input.host !== undefined && { host: input.host }),
      ...('card' in input && { card: input.card }),
    },
    async lease => {
      const opened =
        'card' in input && definition !== undefined && (input.restart || !hasState())
          ? await startFresh(project, run, input, definition)
          : await resumeSaved(project, run, input, definition)
      const workflow = frozenWorkflow(run)
      const config = effectiveConfiguration(run)
      if (opened.telemetryWarning !== undefined) lease.telemetryWarned = true
      const writer = sessionTelemetry(observeRun(run), workflow, config, lease)
      if (opened.status === 'resumed') {
        if (writer === undefined) await reopenRun(run).catch(() => undefined)
        else {
          await writer.reopen()
          await writer.reconcile()
        }
      } else await recoverTerminalFaults(opened.status, writer)
      return {
        ...(opened.worktree !== undefined && { worktree: opened.worktree }),
        result: {
          ...opened,
          ...workflowSummary(atWorktree(project, opened.worktree), workflow, config, lease.engine),
          runId,
          lease: lease.token,
        },
      }
    },
  )
}

function sessionLaunch(
  project: Project,
  launch: StepLaunch,
  steps: readonly Step[],
  configuration: Configuration | undefined,
) {
  const step = steps.find(candidate => candidate.id === launch.id)
  if (step === undefined) throw new Error(`step-unknown: ${launch.id}`)
  return {
    step,
    resolved: {
      ...launch,
      uses:
        skillForStep(
          step,
          name => sessionDefaultSkill(project, name),
          configuration?.steps?.[launch.id]?.skill,
        ) ?? launch.uses,
      interactive: sessionInteractiveOf(launch),
    },
  }
}

const sessionMessage = (launch: StepLaunch, engine: string, worktree: string | undefined) =>
  buildMessage(launch, stepKind(launch.kind, launch.contract), {
    style: engine === 'claude' ? 'slash' : 'instruction',
    isSafeText,
    worktree,
  })

function stepPacket(
  workflow: Workflow,
  configuration: Configuration | undefined,
  context: {
    readonly project: Project
    readonly engine: string
    readonly worktree?: string
  },
  launch: StepLaunch,
) {
  const { step, resolved } = sessionLaunch(
    atWorktree(context.project, context.worktree),
    launch,
    addressedSteps(workflow),
    configuration,
  )
  return {
    ...resolved,
    worktree: context.worktree,
    settings: effectiveSettings(configuration, workflow, step, context.engine),
  }
}

const leaseHash = ({ token }: SessionLease) => createHash('sha256').update(token).digest('hex')

function handleForLease(lease: SessionLease, previous: StepLaunch['previousAgent']) {
  return previous?.host === 'session' &&
    previous.engine === lease.engine &&
    previous.sessionLeaseHash === leaseHash(lease)
    ? previous.sessionId
    : undefined
}

function sessionDispatch(launch: StepLaunch, resumeSessionId?: string) {
  const step = { ...launch }
  delete step.previousAgent
  if (resumeSessionId === undefined) return step
  delete step.handoff
  return { ...step, resumeSessionId }
}

function sessionContext(
  run: RunDirectory,
  lease: SessionLease,
  step: StepLaunch,
): { resumeSessionId?: string; fallback?: string } {
  if (step.context !== 'resume' || requireState(run).steps[step.id]?.contextFallback !== undefined)
    return {}
  if (step.interrupted) return { fallback: 'the step was interrupted' }
  const handle = handleForLease(lease, step.previousAgent)
  if (!handle) return { fallback: 'the preceding step has no session handle for this lease' }
  if (sessionInteractiveOf(step) && handle !== 'conversation')
    return { fallback: 'the interactive step requires the main conversation' }
  return { resumeSessionId: handle }
}

function sessionTelemetry(
  run: ReturnType<typeof observeRun>,
  workflow: Workflow,
  configuration: Configuration | undefined,
  lease: SessionLease,
) {
  if (configuration?.telemetry !== true) return undefined
  const steps = addressedSteps(workflow)
  const { engine } = lease
  return telemetryWriter(run, {
    host: lease.host ?? 'session',
    settings(id) {
      const step = steps.find(candidate => candidate.id === id)
      const effort =
        step === undefined
          ? undefined
          : effectiveSettings(configuration, workflow, step, engine).effort
      return { engine, effort }
    },
    warn(message) {
      if (lease.telemetryWarned === true) return
      lease.telemetryWarned = true
      process.stderr.write(`Warning: ${message}\n`)
    },
  })
}

function sessionAnswer(value: string) {
  if (value === 'approve') return { verdict: 'approved' as const }
  if (value.startsWith('reject:') && value.slice(7).trim() !== '')
    return { verdict: 'rejected' as const, note: value.slice(7) }
  throw new Error('--answer must be approve or reject:<note>')
}

const approvalPrompt = ({ step, question, pr, head }: SessionApproval) => ({
  approval: { step, question },
  approvalTarget: { pr, head },
})

const needsHost = (step: StepLaunch) =>
  step.each !== undefined ||
  step.exhaustedFault !== undefined ||
  kindOf(step.kind).host === true ||
  step.script !== undefined ||
  step.pendingSuccess !== undefined ||
  step.pendingResult !== undefined ||
  stepInputFailure(step) !== undefined

type Selection = Awaited<ReturnType<typeof advanceStep>>
type SessionNext = Partial<ReturnType<typeof approvalPrompt>> & {
  run: RunState
  ready: readonly (Awaited<ReturnType<typeof readyPacket>> | TransferPacket)[]
  events?: readonly StepEvent[]
  held?: Selection['held']
  blocked?: Selection['blocked']
}

function selectedResponse(selected: Selection, events: StepEvent[]): SessionNext {
  return {
    run: selected.held === undefined ? selected.run : 'parked',
    ready: [],
    events,
    held: selected.held,
    blocked: selected.blocked,
  }
}

function hostStepResponse(
  result: StepEvent,
  step: StepLaunch,
  events: StepEvent[],
  { definition, target }: { definition: Step | undefined; target: ApprovalTarget | undefined },
) {
  if (definition !== undefined && stepSettled(definition, result.state))
    return { result: { run: 'running' as const, ready: [], events } }
  const waiting = result.state === 'needs-decision'
  const approval =
    waiting && target !== undefined
      ? { step: step.id, question: approvalQuestion(step), ...target }
      : undefined
  return {
    result: {
      run: waiting || result.state === 'blocked' ? ('parked' as const) : ('running' as const),
      ready: [],
      events,
      ...(approval !== undefined && approvalPrompt(approval)),
    },
    approval,
  }
}

type AdvanceInput = {
  project: Project
  run: ReturnType<typeof observeRun>
  lease: SessionLease
} & NextRequest

type Packet = (launch: StepLaunch) => ReturnType<typeof stepPacket>
type TransferPacket = Pick<ReturnType<Packet>, 'id' | 'kind' | 'attempt' | 'settings'>

async function readyPacket(
  { run, lease }: { run: RunDirectory; lease: SessionLease },
  launch: ReturnType<Packet>,
  fallbackHandoff = false,
) {
  const { resumeSessionId, fallback } = sessionContext(run, lease, launch)
  const reason =
    fallbackHandoff && resumeSessionId !== undefined
      ? 'the continuation could not be dispatched'
      : fallback
  const ready = sessionDispatch(launch, reason === undefined ? resumeSessionId : undefined)
  if (reason !== undefined) {
    await recordContextFallback(run, launch, reason)
    process.stderr.write(`${launch.id}: using handoff — ${reason}\n`)
  }
  const { worktree, settings } = launch
  return { ...ready, worktree, settings, message: sessionMessage(ready, settings.engine, worktree) }
}

const alignmentOperation = (project: Project, run: RunDirectory) =>
  sessionHostOperation(project.main, () => workflowScripts(project), effectiveConfiguration(run))

async function prepareSessionAlignment(project: Project, run: RunDirectory, step: StepLaunch) {
  if (step.uses !== 'pair-capability-align-pr') return step
  const facts =
    step.inputs['alignmentFacts'] ?? (await alignmentFacts(alignmentOperation(project, run), step))
  return { ...step, inputs: { ...step.inputs, alignmentFacts: facts } }
}

async function verifySessionAlignment(
  project: Project,
  run: RunDirectory,
  step: StepLaunch,
  final: string,
) {
  if (step.uses !== 'pair-capability-align-pr') return final
  const facts = step.inputs['alignmentFacts'] as AlignmentFacts | undefined
  if (facts && validAlignment(final, facts)) {
    const result = checkAgentResult(final, kindByName.generic).result
    if (result.status !== 'ok') return final
    const handoff = JSON.parse(String(result.handoff)) as { head?: string; newHead?: string }
    try {
      const observed = await alignmentOperation(
        project,
        run,
      )({
        action: 'approval-target',
        card: String(step.inputs['card']),
      })
      if (matchesAlignmentTarget(observed, facts.pr, handoff.newHead ?? handoff.head)) return final
    } catch {
      // A host read failure cannot confirm an alignment.
    }
  }
  return '```json\n{"status":"failed","summary":"Invalid alignment result","reason":"invalid-result"}\n```'
}

function agentDispatch(
  { project, run, lease, fallbackHandoff }: AdvanceInput,
  packet: Packet,
  {
    host,
    writer,
    events,
  }: { host: WorkflowHost; writer: ReturnType<typeof sessionTelemetry>; events: StepEvent[] },
) {
  return async (launch: StepLaunch, launchStartedAt?: number) => {
    const result: SessionNext = { run: 'running', ready: [], events }
    const routed = packet(launch)
    const { id, kind, attempt, settings } = routed
    if (settings.engine !== lease.engine)
      return { result: { ...result, ready: [{ id, kind, attempt, settings }] } }
    let ready
    try {
      launch = await prepareSessionAlignment(project, run, { ...launch, uses: routed.uses })
      const prepared = { ...routed, inputs: launch.inputs }
      ready = await readyPacket({ run, lease }, prepared, fallbackHandoff)
      const facts = launch.inputs['alignmentFacts']
      if (facts !== undefined)
        ready = {
          ...ready,
          message:
            ready.message +
            '\n\nAuthoritative alignment inputs: ' +
            JSON.stringify({ ...(facts as AlignmentFacts), worktree: lease.worktree }),
        }
    } catch (error) {
      if (!(error instanceof UnsafeMessageError)) throw error
      const failure = await record(run, launch.id, {
        status: 'failed',
        reason: 'unsafe-value',
        summary: error.message,
      })
      await writer?.execution(launch, failure, {
        sent: '',
        final: '',
        startedAt: new Date(launchStartedAt ?? Date.now()),
      })
      await flushOutcomes(host, run, writer)
      await endStep(host, launch, failure)
      return { result }
    }
    return { result: { ...result, ready: [ready] }, launch, launchStartedAt }
  }
}

async function startSessionAgent({
  host,
  run,
  step,
  canStart,
  offer,
  launchStartedAt,
  events,
  steps,
  target,
}: {
  host: WorkflowHost
  run: ReturnType<typeof observeRun>
  step: StepLaunch
  canStart: (step: StepLaunch) => boolean
  offer: ReturnType<typeof agentDispatch>
  launchStartedAt: number | undefined
  events: StepEvent[]
  steps: ReturnType<typeof addressedSteps>
  target: ApprovalTarget | undefined
}) {
  try {
    return offer(canStart(step) ? await startStep(host, run, step) : step, launchStartedAt)
  } catch (error) {
    const failure = await record(run, step.id, {
      status: 'blocked',
      reason: 'risk-floor-unavailable',
      summary: 'Could not read the PR risk floor.',
      detail: (error as Error).message,
    })
    const event = await endStep(host, step, failure)
    return hostStepResponse(event, step, events, {
      definition: steps.find(candidate => candidate.id === step.id),
      target,
    })
  }
}

function sessionReporter(events: StepEvent[], runningOnHost: () => boolean) {
  return (event: StepEvent) => {
    if (event.state !== 'running') events.push(event)
    else if (runningOnHost()) process.stderr.write(`${JSON.stringify({ event })}\n`)
  }
}

async function selectSessionStep(
  { project, run, lease }: AdvanceInput,
  host: WorkflowHost,
  canStart: (step: StepLaunch) => boolean,
  { packet, events }: { packet: Packet; events: StepEvent[] },
) {
  let prepared: StepLaunch | undefined
  let preflightStep: StepLaunch | undefined
  let selected: Awaited<ReturnType<typeof advanceStep>>
  try {
    selected = await advanceStep(host, run, canStart, {
      approval: lease.approval?.step,
      preflight: async step => {
        if (needsHost(step) || packet(step).uses !== 'pair-capability-align-pr') return
        preflightStep = step
        prepared = await prepareSessionAlignment(project, run, { ...step, uses: packet(step).uses })
        preflightStep = undefined
      },
    })
  } catch (error) {
    if (preflightStep === undefined) throw error
    const failure = await record(run, preflightStep.id, {
      status: 'failed',
      reason: 'alignment-preflight',
      summary: 'Alignment preflight failed.',
      detail: (error as Error).message,
    })
    await endStep(host, preflightStep, failure)
    return { result: { run: 'running' as const, ready: [], events } }
  }
  return { selected, prepared }
}

function sessionReply({ answer, lease }: AdvanceInput) {
  const approval = lease.approval
  return answer !== undefined && approval !== undefined
    ? { step: approval.step, answer: sessionAnswer(answer), target: approval }
    : undefined
}

async function advanceSession(
  input: AdvanceInput,
  steps: ReturnType<typeof addressedSteps>,
  packet: Packet,
  writer: ReturnType<typeof sessionTelemetry>,
) {
  const { project, run, lease } = input
  const events: StepEvent[] = []
  let target: ApprovalTarget | undefined
  let runningOnHost = false
  const host = sessionHost(project, run, {
    onPark: approval => (target = approval),
    reply: sessionReply(input),
    worktree: lease.worktree,
    steps,
    host: lease.host,
  })
  host.report = sessionReporter(events, () => runningOnHost)
  const canStart = (step: StepLaunch) =>
    needsHost(step) || packet(step).settings.engine === lease.engine
  const offer = agentDispatch(input, packet, { host, writer, events })
  if (lease.launch !== undefined) return offer(lease.launch, lease.launchStartedAt)
  const selection = await selectSessionStep(input, host, canStart, { packet, events })
  if (selection.result !== undefined) return { result: selection.result }
  const { selected, prepared } = selection
  await writer?.skipped(selected.skipped ?? [])
  const launchStartedAt = writer?.now().getTime()
  await flushOutcomes(host, run, writer)
  const step = prepared ?? selected.ready[0]
  if (step === undefined) return { result: selectedResponse(selected, events) }
  if (needsHost(step)) {
    runningOnHost = true
    const definition = steps.find(candidate => candidate.id === step.id)
    return hostStepResponse(await runStep(host, run, step, writer), step, events, {
      definition,
      target,
    })
  }
  return startSessionAgent({
    host,
    run,
    step,
    canStart,
    offer,
    launchStartedAt,
    events,
    steps,
    target,
  })
}

type NextRequest = { answer?: string | undefined; fallbackHandoff?: boolean | undefined }

function approvalWaiting(lease: SessionLease, { answer, fallbackHandoff }: NextRequest) {
  if (fallbackHandoff && (answer !== undefined || lease.launch?.context !== 'resume'))
    throw new Error('--fallback-handoff requires a reserved resume step')
  if (answer !== undefined && lease.approval === undefined)
    throw new Error('The workflow must be parked at an approval shown in this session')
  return answer === undefined ? lease.approval : undefined
}

export async function nextSession(
  project: Project,
  run: RunDirectory,
  token: string,
  request: NextRequest,
) {
  const result = await withCardSessionLease<SessionNext>(
    project.main,
    run,
    { token },
    async lease => {
      const approval = approvalWaiting(lease, request)
      if (approval !== undefined)
        return { result: { run: 'parked', ready: [], ...approvalPrompt(approval) }, approval }

      const workflow = frozenWorkflow(run)
      const config = effectiveConfiguration(run)
      const packet: Packet = launch => stepPacket(workflow, config, { ...lease, project }, launch)
      const observed = observeRun(run)
      const writer = sessionTelemetry(observed, workflow, config, lease)
      const advanced = await advanceSession(
        { project, run: observed, lease, ...request },
        addressedSteps(workflow),
        packet,
        writer,
      )
      const result: SessionNext = advanced.result
      if (result.run !== 'running')
        await writer?.close(result.held === undefined ? result.run : 'skipped')
      return advanced
    },
  )
  const step = result.ready[0]
  if (step !== undefined && 'message' in step) reportProcessControls(step)
  return result
}

function reportProcessControls(step: StepLaunch) {
  const keys = []
  if (step.timeoutMinutes !== undefined) keys.push('timeout-minutes')
  if (step.retries !== undefined) keys.push('retries')
  if (keys.length > 0)
    process.stderr.write(
      `Warning: ${step.id}: ${keys.join(', ')} apply only to pair-cli run. Session dispatch runs this attempt without a process watchdog or automatic process retries.\n`,
    )
}

function sessionExecution(lease: SessionLease, sessionId?: string) {
  return {
    engine: lease.engine,
    sessionId,
    ...(sessionId !== undefined && { sessionLeaseHash: leaseHash(lease) }),
  }
}

export async function recordSession(
  project: Project,
  run: RunDirectory,
  token: string,
  input: {
    step: string
    file: string
    attempt?: number | undefined
    model?: string | undefined
    sessionId?: string | undefined
    usage?: Usage | undefined
  },
) {
  return withCardSessionLease(project.main, run, { token }, async lease => {
    const { launch } = lease
    const { step, file, model, sessionId, attempt, usage } = input
    if (launch?.id !== step || launch.attempt !== (attempt ?? 1))
      throw new Error(`step-not-reserved: ${step} needs the attempt returned by next`)
    const workflow = frozenWorkflow(run)
    const config = effectiveConfiguration(run)
    const steps = addressedSteps(workflow)
    const host = sessionHost(project, run, {
      steps,
      worktree: lease.worktree,
      host: lease.host,
    })
    const observed = observeRun(run)
    const writer = sessionTelemetry(observed, workflow, config, lease)
    const startedAt = new Date(lease.launchStartedAt ?? Date.now())
    const { resumeSessionId } = sessionContext(run, lease, launch)
    const execution = atWorktree(project, lease.worktree)
    const { resolved } = sessionLaunch(execution, launch, steps, config)
    const sent =
      writer === undefined
        ? ''
        : sessionMessage(sessionDispatch(resolved, resumeSessionId), lease.engine, lease.worktree)
    const final = await verifySessionAlignment(project, run, resolved, readMessage(file))
    const result = await settleAgentStep(host, observed, launch, {
      final,
      model,
      ...sessionExecution(lease, sessionId),
    })
    await writer?.execution(launch, result, { sent, final, usage, startedAt, model })
    await flushOutcomes(host, observed, writer)
    await endStep(host, launch, result)
    if (result.status === 'skipped') await writer?.close('skipped')
    return { result }
  })
}

export async function renewSession(main: string, run: RunDirectory, token: string) {
  return withCardSessionLease(main, run, { token }, async lease => ({
    result: { renewed: true },
    ...(lease.launch !== undefined && { launch: lease.launch }),
    launchStartedAt: lease.launchStartedAt,
    approval: lease.approval,
  }))
}

export async function stopSession(main: string, run: RunDirectory, token: string) {
  return withCardSessionLease(main, run, { token }, async () => ({
    result: { stopped: true },
    stop: true,
  }))
}
