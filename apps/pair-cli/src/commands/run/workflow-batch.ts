import { createHash } from 'crypto'
import { dirname, join, resolve } from 'path'
import { createInterface } from 'node:readline/promises'
import {
  chooseWorkflow,
  ENGINE_CREDITS_EXHAUSTED,
  checkpointCanResume,
  completedRun,
  blockedBy,
  dependencyGraph,
  effectiveFactorySelection,
  effectiveSelection,
  effectiveConfiguration,
  factoryLineKey,
  factorySelectionFacts,
  FROZEN_WORKFLOW,
  QuotaParkedError,
  limitMessage,
  parseWorkflow,
  matches,
  orderCards,
  recordFactoryStart,
  readFactoryStarts,
  recordFactorySkip,
  RunLimitStop,
  selectFactoryCards,
  stoppedApproval,
  stoppedLoop,
  type CardSelection,
  type FactorySelection,
  type FactoryStartResult,
  type FactoryStepRange,
  type Filter,
  type RetryBackoff,
  type LimitReason,
  type WorkflowsConfig,
} from '@pair/workflows'
import { loadConfigWithOverrides } from '#config'
import { acquireCardLock } from './card-lock'
import { withFactoryRecordLock } from '../factory/record-lock'
import { MACROSTATES } from './card-readiness'
import { mainCheckoutOrCwd } from './main-checkout'
import { isInterrupted, whileInterruptible } from './interrupt'
import { quotaPark, quotaWaits, runPool, type PoolInput } from './workflow-pool'
import { availableWorkflowNames, checkWorkflow, locateWorkflow } from './workflow-source'
import { formatError } from '@pair/workflows'
import { inPooledCard } from './pooled-card'
import { createConsoleSink, routeConsoleTo, type ConsoleSink } from './run-renderer'
import { resumedRun, resumeFirst, resumeTimes, type Resumed } from './workflow-resume'
import { acquireRunLock } from './run-lock'
import { projectWorkingArea } from './run-context'
import {
  batchWaitDirectory,
  checkpointVersion,
  savedRunState,
  savedWorkflow,
  withRunProgress,
} from './workflow-saved-state'
import {
  matchesWorkflowCard,
  pendingWorkflowCard,
  readWorkflowCards,
  selectionBoardError,
  type SelectionRun,
  type WorkflowCard,
  type WorkflowSelection,
} from './workflow-selection'
import {
  configureWorkflowRun,
  frozenTierLabels,
  retryBackoff,
  handleWorkflowRun,
  migrateCompletedRunTelemetry,
  resolveWorkflowDefinition,
  resolveWorkflowRun,
  usesTierLabels,
  workflowConfiguration,
  type RecordFactorySpend,
  type Services,
} from './workflow-host'
import type { RunCommandConfig, RunScopeOptions, RunWorkflowBatch } from './parser'

type Outcome = 'done' | 'failed' | 'parked' | 'waiting' | 'skipped' | 'not-applicable'
export interface BatchOutcome {
  readonly id: string
  readonly outcome: Outcome
  readonly limit?: LimitReason
  readonly lastStep?: string
  readonly reason?: string
  readonly skipReason?: 'card-held'
  readonly checkpoint?: { readonly runDir: string; version: string }
  readonly retryWhen?: () => Promise<boolean>
  readonly observedCheckpoint?: {
    readonly runDir: string
    version: string
    readonly workflow: string
    runningStep?: string
  }
}

export const parkedAtLimit = (id: string, limit: LimitReason) =>
  ({ id, outcome: 'parked', limit, reason: limitMessage(limit) }) as const

const isCompleted = (result: BatchOutcome | undefined) =>
  result?.outcome === 'done' || (result?.outcome === 'skipped' && result.skipReason !== 'card-held')

interface Schedulable {
  readonly id: string
  readonly prerequisites: readonly string[]
}

async function refreshDependencyFacts(
  read: NonNullable<WorkflowSelection['readDependencies']>,
  ids: readonly string[],
  facts: Map<string, Schedulable>,
  errors: Map<string, string>,
) {
  if (ids.length === 0) return
  try {
    const fresh = new Map((await read(ids)).map(row => [row.id, row]))
    for (const id of ids) {
      const row = fresh.get(id)
      if (row && !row.error) {
        facts.set(id, row)
        errors.delete(id)
      } else errors.set(id, row?.error ?? 'dependency facts missing')
    }
  } catch (error) {
    for (const id of ids) errors.set(id, String(error))
  }
}

function trackDependencies(
  cards: readonly Schedulable[],
  prior: Map<string, BatchOutcome>,
  read: WorkflowSelection['readDependencies'],
) {
  const selected = new Set(cards.map(card => card.id))
  const pending = new Set(cards.filter(card => !prior.has(card.id)).map(card => card.id))
  const facts = new Map(cards.map(card => [card.id, card]))
  const errors = new Map<string, string>()
  let refresh = Promise.resolve()
  let updating = 0
  return {
    start: (id: string) => pending.delete(id),
    pending: () => [...pending],
    isSettled: (id: string) => prior.has(id),
    isSelected: (id: string) => selected.has(id),
    close: (id: string) => {
      if (!selected.has(id)) return false
      prior.set(id, { id, outcome: 'done' })
      return true
    },
    updating: () => updating > 0,
    error: (id: string) => errors.get(id),
    blocked: (id: string) => {
      const card = facts.get(id)
      return card ? blockedBy(card, selected, dep => isCompleted(prior.get(dep))) : []
    },
    outside: (id: string) => facts.get(id)?.prerequisites.filter(dep => !selected.has(dep)),
    afterCompletion: () => {
      if (read === undefined || pending.size === 0) return refresh
      updating++
      refresh = refresh
        .then(() => refreshDependencyFacts(read, [...pending], facts, errors))
        .finally(() => {
          updating--
        })
      return refresh
    },
  }
}

type ExternalDependencies = {
  intervalMs: number
  readClosed: NonNullable<WorkflowSelection['readClosed']>
  readMerged?: WorkflowSelection['readMerged']
  onClosed?: (id: string) => void
  keepWaiting?: (id: string) => boolean
  retained?: (id: string) => boolean
}

function watchExternalDependencies(
  deps: ReturnType<typeof trackDependencies>,
  external: ExternalDependencies,
) {
  const closed = new Set<string>()
  const closedUnmerged = new Set<string>()
  const open = (id: string) => (deps.outside(id) ?? []).filter(dep => !closed.has(dep))
  const refsFor = (id: string) => [...open(id), ...deps.blocked(id).filter(deps.isSettled)]
  const ids = () => [...new Set(deps.pending().flatMap(refsFor))]
  const retained = (id: string) => deps.isSelected(id) || external.retained?.(id) === true
  const markUnmerged = (selected: string[], merged: readonly string[]) => {
    for (const id of selected) if (!merged.includes(id)) closedUnmerged.add(id)
  }
  return {
    open,
    intervalMs: external.intervalMs,
    needed: () =>
      ids().some(id =>
        deps.isSelected(id) ? (external.keepWaiting?.(id) ?? true) : !closedUnmerged.has(id),
      ),
    refresh: async () => {
      const refs = ids()
      if (refs.length === 0) return
      const closedCards = await external.readClosed(refs).catch(() => [])
      const selected = closedCards.filter(retained)
      const merged = selected.length ? await external.readMerged?.(selected).catch(() => []) : []
      const resolved = [...closedCards.filter(id => !retained(id)), ...(merged ?? [])]
      markUnmerged(selected, merged ?? [])
      for (const id of resolved) {
        closed.add(id)
        if (deps.close(id)) external.onClosed?.(id)
      }
      if (resolved.length > 0) await deps.afterCompletion()
    },
  }
}

function keepWaiting(
  prior: Map<string, BatchOutcome>,
  polling?: PoolInput<never, BatchOutcome>['polling'],
) {
  return (id: string) => {
    const result = prior.get(id)
    return result === undefined || (polling?.keepsAlive?.(result) ?? true)
  }
}

function makeExternal(
  deps: ReturnType<typeof trackDependencies>,
  external: ExternalDependencies | undefined,
  prior: Map<string, BatchOutcome>,
  polling?: PoolInput<never, BatchOutcome>['polling'],
) {
  return (
    external &&
    watchExternalDependencies(deps, { ...external, keepWaiting: keepWaiting(prior, polling) })
  )
}

interface ScheduleOptions {
  limit: number
  limits?: Services['limits']
  polling?: PoolInput<never, BatchOutcome>['polling']
  refreshDependencies?: WorkflowSelection['readDependencies']
  external?: ExternalDependencies
  delay?: NonNullable<PoolInput<Schedulable, BatchOutcome>['delay']>
}

export async function scheduleWorkflowCards<T extends Schedulable>(
  cards: readonly T[],
  options: ScheduleOptions,
  prior: Map<string, BatchOutcome>,
  launch: (card: T) => Promise<BatchOutcome>,
): Promise<BatchOutcome[]> {
  const { limit, limits, polling, delay } = options
  dependencyGraph(cards)
  const deps = trackDependencies(cards, prior, options.refreshDependencies)
  const external = makeExternal(deps, options.external, prior, polling)
  if (external && !limits?.check()) await external.refresh()
  const blocked = (id: string) => [...deps.blocked(id), ...(external?.open(id) ?? [])]
  await runPool<T, BatchOutcome>({
    items: cards.filter(card => !prior.has(card.id)),
    limit,
    ready: card => !deps.updating() && !deps.error(card.id) && blocked(card.id).length === 0,
    mayStart: () => !isInterrupted() && !limits?.check() && !quotaPark(),
    ...(limits && { remaining: limits.remaining }),
    ...waits({ delay, polling, external }, prior),
    worker: async card => {
      deps.start(card.id)
      const result = await launch(card)
      if (isCompleted(result) && !limits?.check()) await deps.afterCompletion()
      prior.set(card.id, result)
      return result
    },
    notStarted: ({ id }) => {
      const parked = quotaPark()
      const reason = isInterrupted()
        ? 'interrupted'
        : (parked?.message ??
          deps.error(id) ??
          `waiting for ${blocked(id)
            .map(dep => `#${dep}`)
            .join(', ')}`)
      const stopped = limits?.check()
      const result = stopped
        ? parkedAtLimit(id, stopped)
        : { id, outcome: parked ? ('parked' as const) : ('waiting' as const), reason }
      prior.set(id, result)
      return result
    },
    onWorkerError: ({ id }, error) => {
      const result = workerError(id, error)
      prior.set(id, result)
      return result
    },
  })
  return cards.map(({ id }) => withOutsideDependencies(prior.get(id)!, deps.outside(id)))
}

function workerError(id: string, error: unknown): BatchOutcome {
  if (error instanceof RunLimitStop) return parkedAtLimit(id, error.reason)
  const outcome = error instanceof QuotaParkedError ? 'parked' : 'failed'
  return { id, outcome, reason: (error as Error).message }
}

/** What the pool waits on besides its workers. */
function waits(
  {
    delay,
    polling,
    external,
  }: {
    delay: NonNullable<PoolInput<Schedulable, BatchOutcome>['delay']> | undefined
    polling: PoolInput<never, BatchOutcome>['polling']
    external: ReturnType<typeof makeExternal>
  },
  prior: Map<string, BatchOutcome>,
) {
  return {
    ...(delay && { delay }),
    ...(polling && { polling: withRefresh(polling, prior) }),
    ...(external && { pendingPoll: external }),
  }
}

function withRefresh(
  polling: NonNullable<PoolInput<never, BatchOutcome>['polling']>,
  prior: Map<string, BatchOutcome>,
) {
  return {
    ...polling,
    refresh: (result: BatchOutcome) => {
      const known = prior.get(result.id)
      const update = isCompleted(known) ? known : polling.refresh?.(result)
      if (update !== undefined) prior.set(update.id, update)
      return update
    },
  }
}

function withOutsideDependencies(
  outcome: BatchOutcome,
  outside: readonly string[] = [],
): BatchOutcome {
  if (!outside.length) return outcome
  const reason = [outcome.reason, `outside selection: ${outside.map(id => `#${id}`).join(', ')}`]
    .filter(Boolean)
    .join(' · ')
  return { ...outcome, reason }
}

const split = (value: string | undefined) => value?.split(',').map(part => part.trim())
function flagsOf(request: RunScopeOptions, assignee?: string): Filter {
  const status = split(request.status)
  if (status?.some(one => !MACROSTATES.some(state => state === one)))
    throw new Error(`invalid --status: use ${MACROSTATES.join(', ')}`)
  const has = request.filter === '*' ? undefined : split(request.filter)
  const login = request.assignee === '@me' ? assignee : request.assignee
  if (request.assignee === '@me' && !login) throw new Error('cannot resolve --assignee @me')
  return { ...(status && { status }), ...(has && { has }), ...(login && { assignee: [login] }) }
}

interface Plan {
  readonly selected: readonly WorkflowCard[]
  readonly excluded: readonly BatchOutcome[]
  readonly prior: Map<string, BatchOutcome>
  readonly limit: number
  readonly limitSource: 'flag' | 'line' | 'configuration' | 'default'
  readonly runId: (id: string) => string
  readonly summary: string
  readonly readClosed: WorkflowSelection['readClosed']
  readonly readMerged: WorkflowSelection['readMerged']
  readonly readDependencies: WorkflowSelection['readDependencies']
  readonly members: ReadonlyMap<string, readonly string[]>
  readonly retained: (id: string) => boolean
  readonly resumed: Map<string, Resumed>
  readonly backoff: RetryBackoff
}

type BatchRequest = {
  config: RunCommandConfig
  request: RunWorkflowBatch
  services: Services
  planningLimits?: Services['limits']
  registerInterruptCleanup?: (cleanup: () => void) => void
  recordSpend?: RecordFactorySpend
}
type BatchDefinition = NonNullable<ReturnType<typeof resolveWorkflowDefinition>>

const batchRunId = (request: RunWorkflowBatch, workflow: string) => (id: string) =>
  `${request.runId ?? workflow}-${id}`

function summaryDirectory(
  request: RunWorkflowBatch,
  runs: string,
  workflow: string,
  statusScope?: { filter: CardSelection['filter']; flags: Filter },
): string {
  const scope = createHash('sha256')
    .update(
      JSON.stringify({
        cards: request.cards,
        root: request.root,
        filter: request.filter,
        assignee: request.assignee,
        status: request.status,
        configuration: request.config,
        override: request.configOverride,
        params: request.params,
        paramsFile: request.paramsFile,
        runId: request.runId,
        factory: request.factory && { file: request.factory.file, line: request.factory.line },
        statusScope,
      }),
    )
    .digest('hex')
    .slice(0, 16)
  return join(runs, `${workflow}-selection-${scope}`)
}

function priorFromSummary(fs: Services['fs'], summary: string): BatchOutcome[] {
  if (!fs.existsSync(summary)) return []
  try {
    const saved = JSON.parse(fs.readFileSync(summary)) as { cards: BatchOutcome[] }
    return saved.cards
  } catch {
    return []
  }
}

const memberPath = (members: string, id: string) => join(members, `card-${encodeURIComponent(id)}`)

const hasMember = (fs: Services['fs'], dir: string, id: string) =>
  fs.existsSync(memberPath(join(dir, 'members'), id))

type Selection = ReturnType<typeof effectiveSelection>

function selectionOutcome(
  card: WorkflowCard,
  selection: Selection,
  { run, done, pastStatus }: { run: SelectionRun | undefined; done: boolean; pastStatus: boolean },
): BatchOutcome | undefined {
  const { id } = card
  const error = card.error ?? (pastStatus ? undefined : selectionBoardError(card, selection))
  if (error !== undefined) return { id, outcome: 'failed', reason: error }
  // A member retains its original status eligibility while its batch is unfinished.
  const accepts: Selection['accepts'] = pastStatus
    ? facts => selection.accepts(facts) || selection.needsStatus(facts)
    : selection.accepts
  if (!matchesWorkflowCard(card, accepts, done ? undefined : run))
    return {
      id,
      outcome: 'not-applicable',
      reason: card.closed ? 'card closed' : 'selection filter',
    }
  return done ? { id, outcome: 'skipped', reason: 'workflow already complete' } : undefined
}

function selectCards(
  cards: readonly WorkflowCard[],
  order: Selection['order'],
  outcomeFor: (card: WorkflowCard) => BatchOutcome | undefined,
) {
  const prior = new Map<string, BatchOutcome>()
  const excluded: BatchOutcome[] = []
  const selected = orderCards(cards, order).filter(card => {
    const outcome = outcomeFor(card)
    if (outcome?.outcome === 'not-applicable') {
      excluded.push(outcome)
      return false
    }
    if (outcome !== undefined) prior.set(card.id, outcome)
    return true
  })
  return { selected, prior, excluded }
}

async function loadDependencies(
  { selected, prior }: ReturnType<typeof selectCards>,
  read: WorkflowSelection['readDependencies'],
): Promise<readonly WorkflowCard[]> {
  const ids = selected.filter(card => prior.get(card.id)?.outcome !== 'failed').map(card => card.id)
  if (read === undefined || ids.length === 0) return selected
  const dependencies = new Map((await read(ids)).map(facts => [facts.id, facts]))
  return selected.map(card => {
    const outcome = prior.get(card.id)
    if (outcome?.outcome === 'failed') return card
    const facts = dependencies.get(card.id)
    const reason = facts === undefined ? 'dependency facts missing' : facts.error
    if (reason === undefined) return { ...card, ...facts }
    prior.set(
      card.id,
      outcome?.outcome === 'skipped'
        ? { ...outcome, reason: `workflow already complete · dependency read: ${reason}` }
        : { id: card.id, outcome: 'failed', reason },
    )
    return card
  })
}

function selectedStatus(
  workflow: CardSelection | undefined,
  config: CardSelection | undefined,
  flags: Filter,
) {
  const filter = config?.filter ?? workflow?.filter
  return filter?.status || flags.status ? { filter, flags } : undefined
}

function batchConfiguration(
  { config, request, services }: BatchRequest,
  resolved: BatchDefinition,
  runId: Plan['runId'],
  card?: WorkflowCard,
): ReturnType<typeof workflowConfiguration> {
  const run = card ? { ...request, card: card.id, runId: runId(card.id) } : { ...request, card: '' }
  try {
    const cardLabels = card && (frozenTierLabels(resolved, run, services.fs) ?? card.labels)
    return workflowConfiguration(config, run, services, { ...resolved, cardLabels })
  } catch (error) {
    return { errors: [error instanceof Error ? error.message : String(error)], warnings: [] }
  }
}

function retainedMember(
  fs: Services['fs'],
  run: SelectionRun,
  {
    id,
    workflow,
    member,
    completed,
  }: { id: string; workflow: string; member: string; completed: boolean },
): boolean {
  return (
    savedRunState({ card: id, restart: false }, run.dir, fs)?.workflow.name === workflow &&
    (completed || fs.existsSync(member))
  )
}

function historicalWorkflow(
  fs: Services['fs'],
  id: string,
  workflow: string,
  { root, dir }: { root: string; dir: string },
) {
  try {
    const saved = savedWorkflow({ card: id, restart: false }, root, fs)
    return saved?.state.workflow.name === workflow ? saved.workflow : undefined
  } catch (error) {
    if (root === dir) throw error
    const source = join(root, FROZEN_WORKFLOW)
    try {
      return fs.existsSync(source)
        ? parseWorkflow(fs.readFileSync(source), join(root, `${workflow}.yaml`), true).workflow
        : undefined
    } catch {
      return undefined
    }
  }
}

function priorSelection(
  input: BatchRequest,
  definition: BatchDefinition,
  flags: Filter,
  workflowOnly = false,
) {
  const { request, services } = input
  const {
    main,
    workflow: { name: workflow },
  } = definition
  const runId = batchRunId(request, workflow)
  return (id: string) => {
    const dir = join(main, '.pair/working/runs', runId(id))
    const saved = savedWorkflow({ card: id, restart: false }, dir, services.fs)
    if (saved?.state.workflow.name !== workflow) return undefined
    const archive = join(dir, 'archive')
    const roots = !services.fs.existsSync(archive)
      ? [dir]
      : [dir, ...services.fs.readdirSync(archive).map(entry => join(archive, entry.name))]
    return roots.flatMap(root => {
      const historical = historicalWorkflow(services.fs, id, workflow, { root, dir })
      if (historical?.name !== workflow) return []
      const history = join(root, 'configuration-history')
      const dirs =
        workflowOnly || !services.fs.existsSync(history)
          ? [root]
          : [root, ...services.fs.readdirSync(history).map(entry => join(history, entry.name))]
      return dirs.flatMap(path => {
        try {
          return [
            selectedStatus(
              historical.select,
              workflowOnly
                ? undefined
                : effectiveConfiguration({ files: services.fs, dir: path })?.select,
              flags,
            ),
          ]
        } catch (error) {
          if (path === dir) throw error
          return []
        }
      })
    })
  }
}

type MemberStateContext = {
  fs: Services['fs']
  main: string
  workflow: string
  runs: string
  directory: string
  stableDirectory: string
  directoryOf: (scope: ReturnType<typeof selectedStatus>) => string
  members: Map<string, readonly string[]>
  completed: Set<string>
  runId: (id: string) => string
  runOf: (id: string) => SelectionRun | undefined
  legacySelection: (id: string) => ReturnType<typeof selectedStatus>[] | undefined
  previousSelection: (id: string) => ReturnType<typeof selectedStatus>[] | undefined
  select: CardSelection | undefined
  flags: Filter
}

function historicalMemberPaths(
  id: string,
  directoryOf: MemberStateContext['directoryOf'],
  selections: MemberStateContext['previousSelection'][],
) {
  return selections.flatMap(get =>
    (get(id) ?? []).map(scope => memberPath(join(directoryOf(scope), 'members'), id)),
  )
}

const priorScope = (
  closed: boolean | undefined,
  selections: ReturnType<MemberStateContext['previousSelection']>,
) => (closed ? selections?.[0] : undefined)

function memberState({
  fs,
  main,
  workflow,
  runs,
  directory,
  stableDirectory,
  directoryOf,
  members,
  completed,
  runId,
  runOf,
  previousSelection,
  legacySelection,
  select,
  flags,
}: MemberStateContext) {
  return ({ id, error, closed }: WorkflowCard, cardSelection: CardSelection | undefined) => {
    const scope =
      priorScope(closed, previousSelection(id)) ?? selectedStatus(select, cardSelection, flags)
    const memberDirectory = directoryOf(scope)
    const member = memberDirectory && memberPath(join(memberDirectory, 'members'), id)
    const commonMember = memberPath(join(directory, 'members'), id)
    const stableMember = memberPath(join(stableDirectory, 'members'), id)
    if (member !== undefined) members.set(id, [member, commonMember, stableMember])
    const run = runOf(id)
    const savedRun = { files: fs, dir: join(runs, runId(id)), workflow, main }
    const done =
      error === undefined && run !== undefined && completedRun(run, { card: id, workflow })
    const pastStatus =
      member !== undefined &&
      retainedMember(fs, savedRun, {
        id,
        workflow,
        member:
          [
            stableMember,
            commonMember,
            member,
            ...historicalMemberPaths(id, directoryOf, [previousSelection, legacySelection]),
          ].find(path => fs.existsSync(path)) ?? member,
        completed: memberDirectory === directory && completed.has(id),
      })
    return { run, done, pastStatus }
  }
}

function membershipDirectory(runs: string, selection: string) {
  return join(runs, selection.slice(runs.length + 1).replace('-selection-', '-membership-'))
}

function selectionHistory(fs: Services['fs'], summary: string) {
  const previous = priorFromSummary(fs, summary)
  return {
    completed: new Set(previous.filter(isCompleted).map(card => card.id)),
    parked: new Set(previous.filter(card => card.outcome === 'parked').map(card => card.id)),
  }
}

function selectionRun(
  input: BatchRequest,
  definition: BatchDefinition,
  runs: string,
  runId: (id: string) => string,
) {
  return (id: string) =>
    input.request.restart
      ? undefined
      : {
          files: input.services.fs,
          dir: join(runs, runId(id)),
          workflow: definition.workflow.name,
          main: definition.main,
        }
}

function retainedMembers(
  fs: Services['fs'],
  directoryOf: MemberStateContext['directoryOf'],
  dirs: string[],
  selections: MemberStateContext['previousSelection'][],
) {
  return (id: string) =>
    [...dirs, ...selections.flatMap(get => (get(id) ?? []).map(directoryOf))].some(dir =>
      hasMember(fs, dir, id),
    )
}

function selectionScope(
  input: BatchRequest,
  definition: BatchDefinition,
  configured: CardSelection | undefined,
  flags: Filter,
) {
  const request = input.request
  const fs = input.services.fs
  const { name: workflow, select } = definition.workflow
  const runs = join(definition.main, '.pair/working/runs')
  const directoryOf = (scope: ReturnType<typeof selectedStatus>) =>
    summaryDirectory(request, runs, workflow, scope)
  const directory = directoryOf(selectedStatus(select, configured, flags))
  const stableDirectory = membershipDirectory(runs, directoryOf(undefined))
  const summary = join(directory, 'summary.json')
  const members = new Map<string, readonly string[]>()
  const { completed, parked } = selectionHistory(fs, summary)
  const runId = batchRunId(request, workflow)
  const previousSelection = priorSelection(input, definition, flags)
  const legacySelection = priorSelection(input, definition, flags, true)
  const stateFor = memberState({
    fs,
    main: definition.main,
    workflow,
    runs,
    directory,
    stableDirectory,
    directoryOf,
    members,
    completed,
    runId,
    runOf: selectionRun(input, definition, runs, runId),
    previousSelection,
    legacySelection,
    select,
    flags,
  })
  return {
    summary,
    members,
    stateFor,
    parked,
    retained: retainedMembers(
      fs,
      directoryOf,
      [directory, stableDirectory],
      [previousSelection, legacySelection],
    ),
  }
}

function restartOutcome(
  card: WorkflowCard,
  selection: Selection,
  state: Parameters<typeof selectionOutcome>[2],
  retain: boolean,
): BatchOutcome | undefined {
  const outcome = selectionOutcome(card, selection, state)
  if (
    retain &&
    outcome?.outcome === 'not-applicable' &&
    selectionOutcome(card, selection, { ...state, pastStatus: true }) === undefined
  )
    return { id: card.id, outcome: 'parked', reason: 'previous run awaits resolution' }
  return outcome
}

async function closedMemberOutcomes(
  cards: readonly WorkflowCard[],
  parked: Set<string>,
  stateFor: ReturnType<typeof selectionScope>['stateFor'],
  {
    configured,
    readMerged,
  }: {
    configured: (card: WorkflowCard) => CardSelection | undefined
    readMerged: WorkflowSelection['readMerged']
  },
) {
  const retained = cards.filter(
    card => card.closed && (parked.has(card.id) || stateFor(card, configured(card)).pastStatus),
  )
  const merged = new Set((await readMerged?.(retained.map(card => card.id)).catch(() => [])) ?? [])
  return new Map(
    retained.map(card => [
      card.id,
      merged.has(card.id)
        ? { id: card.id, outcome: 'done' as const }
        : { id: card.id, outcome: 'parked' as const, reason: 'closed without confirmed merge' },
    ]),
  )
}

/** Reads the batch cards; later reads of one card use the limits of its own tier, when it has one. */
async function readBatchCards(
  input: BatchRequest,
  resolved: BatchDefinition,
  base: ReturnType<typeof workflowConfiguration>['plan'],
) {
  const { request, services } = input
  const { fs, deps } = services
  const runId = batchRunId(request, resolved.workflow.name)
  const tiered = usesTierLabels(resolved, request)
  let cards: readonly WorkflowCard[] = []
  const effectiveOf = (id: string) => {
    const card = tiered ? cards.find(one => one.id === id) : undefined
    const plan = card && batchConfiguration(input, resolved, runId, card).plan
    return (plan ?? base)?.configuration
  }
  const signal = planningSignal(input.planningLimits)
  const selection = await (deps.workflow?.readSelection ?? readWorkflowCards)(
    { fs, ...resolved, effectiveOf, ...(signal && { signal }) },
    request.factory === undefined
      ? request
      : {
          ...request,
          // ADR-043 ranks unfinished cards by status even when selection does not use it.
          factoryFacts: [
            ...new Set([...factorySelectionFacts(request.factory.selection), 'status' as const]),
          ],
        },
  )
  cards = selection.cards
  return selection
}

function closedSelection(
  input: BatchRequest,
  resolved: BatchDefinition,
  configured: CardSelection | undefined,
  card: WorkflowCard,
) {
  if (!usesTierLabels(resolved, input.request)) return configured
  const runId = batchRunId(input.request, resolved.workflow.name)
  return batchConfiguration(input, resolved, runId, card).plan?.configuration.select ?? configured
}

function closedOptions(
  input: BatchRequest,
  resolved: BatchDefinition,
  configured: CardSelection | undefined,
  readMerged: WorkflowSelection['readMerged'],
) {
  return {
    configured: (card: WorkflowCard) => closedSelection(input, resolved, configured, card),
    readMerged,
  }
}

// #830: a card with an unfinished run keeps its place whatever its status.
const pastStatusIf = <S extends object>(resumable: boolean, state: S) =>
  resumable ? { ...state, pastStatus: true } : state

function plannedOutcome(
  input: BatchRequest,
  resolved: BatchDefinition,
  {
    tiered,
    configured,
    flags,
    scope: { stateFor, parked },
  }: {
    tiered: boolean
    configured: CardSelection | undefined
    flags: Filter
    scope: ReturnType<typeof selectionScope>
  },
) {
  const { request } = input
  const { select, name } = resolved.workflow
  const runId = batchRunId(request, name)
  return (card: WorkflowCard, resumable = false): BatchOutcome | undefined => {
    let cardSelection = configured
    if (tiered && !card.closed && card.error === undefined) {
      const outcome = batchConfiguration(input, resolved, runId, card)
      if (outcome.errors.length > 0) {
        const invocation = effectiveSelection(undefined, undefined, flags)
        const scope = selectionOutcome(card, invocation, stateFor(card, undefined))
        if (scope?.outcome === 'not-applicable') return scope
        return { id: card.id, outcome: 'failed', reason: outcome.errors.join(' · ') }
      }
      cardSelection = outcome.plan?.configuration.select
    }
    return restartOutcome(
      card,
      effectiveSelection(select, cardSelection, flags),
      pastStatusIf(resumable, stateFor(card, cardSelection)),
      request.restart === true && parked.has(card.id),
    )
  }
}

function factoryCandidates(
  factory: FactorySelection,
  cards: readonly WorkflowCard[],
  {
    resumed,
    prior,
    completed,
  }: {
    resumed: ReadonlyMap<string, Resumed>
    prior: Map<string, BatchOutcome>
    completed: (card: WorkflowCard) => boolean
  },
): ReturnType<typeof selectCards> {
  const { maximum, ...selection } = effectiveFactorySelection(factory)
  const known = orderCards(
    cards.filter(card => prior.has(card.id) || (resumed.has(card.id) && card.status !== 'Done')),
    selection.order,
  )
  const picked = selectFactoryCards(
    selection,
    cards.filter(card => !prior.has(card.id) && !resumed.has(card.id)),
  )
  let remaining = maximum ?? Infinity
  const selected = [
    ...resumeFirst({ selected: known }, resumed).selected,
    ...picked.selected,
  ].filter(card => {
    const { id } = card
    const outcome = prior.get(id) ?? resumed.get(id)?.outcome
    if (outcome !== undefined) prior.set(id, outcome)
    else if (completed(card))
      prior.set(id, { id, outcome: 'skipped', reason: 'workflow already complete' })
    else if (remaining <= 0) return false
    else remaining--
    return true
  })
  return { selected, prior, excluded: [] }
}

function workflowCandidates(
  cards: readonly WorkflowCard[],
  resumed: ReadonlyMap<string, Resumed>,
  closed: Map<string, BatchOutcome>,
  { order, outcomeOf }: { order: Selection['order']; outcomeOf: ReturnType<typeof plannedOutcome> },
) {
  const candidates = selectCards(cards, order, card => {
    const live = resumed.get(card.id)
    return closed.get(card.id) ?? live?.outcome ?? outcomeOf(card, live !== undefined)
  })
  return resumeFirst(candidates, resumed)
}

function batchParallelism(
  request: RunWorkflowBatch,
  base: ReturnType<typeof workflowConfiguration>['plan'],
) {
  const configured = base?.configuration.parallel
  return {
    limit: request.parallel ?? configured ?? 1,
    limitSource:
      request.factory?.parallelSource ?? (configured === undefined ? 'default' : 'configuration'),
  } as const
}

async function planBatch(input: BatchRequest, resolved: BatchDefinition): Promise<Plan> {
  const { request } = input
  const { name: workflow, select } = resolved.workflow
  const runId = batchRunId(request, workflow)
  const tiered = usesTierLabels(resolved, request)
  const base = tiered ? batchConfiguration(input, resolved, runId).plan : resolved.configuration
  const { cards, assignee, readDependencies, readClosed, readMerged } = await readBatchCards(
    input,
    resolved,
    base,
  )
  const configured = base?.configuration.select
  const flags = flagsOf(request, assignee)
  const scope = selectionScope(input, resolved, configured, flags)
  const { stateFor, summary, members, parked, retained } = scope
  const options = closedOptions(input, resolved, configured, readMerged)
  const closed = await closedMemberOutcomes(cards, parked, stateFor, options)
  const resumed = new Map<string, Resumed>()
  // The pool bounds its own wait and parks pending cards when it wakes at the limit.
  const backoff = retryBackoff(resolved.project, { ...input.services, limits: undefined })
  for (const card of cards) {
    const live = resumedRun(request, card, stateFor(card, configured).run, backoff)
    if (live !== undefined) resumed.set(card.id, live)
  }
  const ordered = request.factory
    ? factoryCandidates(request.factory.selection, cards, {
        resumed,
        prior: closed,
        completed: card => stateFor(card, configured).done,
      })
    : workflowCandidates(cards, resumed, closed, {
        order: effectiveSelection(select, configured).order,
        outcomeOf: plannedOutcome(input, resolved, { tiered, configured, flags, scope }),
      })
  return {
    ...ordered,
    selected: await loadDependencies(ordered, readDependencies),
    readDependencies,
    readClosed,
    readMerged,
    ...batchParallelism(request, base),
    runId,
    summary,
    members,
    retained,
    resumed,
    backoff,
  }
}

function printOutcome(result: BatchOutcome): void {
  const step = result.lastStep ? ` · ${result.lastStep}` : ''
  const reason = result.reason ? ` — ${result.reason}` : ''
  console.log(`  #${result.id}: ${result.outcome}${step}${reason}`)
}

function previewBatch(plan: Plan): number {
  dependencyGraph(plan.selected)
  console.log(
    `  Dry run: ${
      plan.selected
        .filter(card => !plan.prior.has(card.id))
        .map(card => card.id)
        .join(', ') || 'no eligible cards'
    }; parallel ${plan.limit}. Nothing was launched.`,
  )
  for (const result of [...plan.prior.values(), ...plan.excluded]) printOutcome(result)
  return [...plan.prior.values()].some(card => card.outcome === 'failed') ? 1 : 0
}

function workflowArgument(name: string, quoted: string): [string[], string[]] {
  return name.startsWith('-') ? [[], ['--', quoted]] : [[quoted], []]
}

/** The `--param` and `--params-file` options a request was launched with. */
const paramOptions = ({ params = {}, paramsFile }: BatchRequest['request']): [string, string][] => [
  ...Object.entries(params).map(([name, value]): [string, string] => [
    '--param',
    `${name}=${value}`,
  ]),
  ...(paramsFile === undefined ? [] : [['--params-file', paramsFile] as [string, string]]),
]

const configFlags = (config: BatchRequest['config']): string[] => [
  ...(config.telemetry === undefined ? [] : [config.telemetry ? '--telemetry' : '--no-telemetry']),
  ...(config.approveProjectTrust ? ['--approve-project-trust'] : []),
  ...(config.approveIneligible ? ['--approve-ineligible'] : []),
  ...(config.output ? [`--${config.output}`] : []),
  ...(config.verbose ? ['--verbose'] : []),
  ...(config.noColor ? ['--no-color'] : []),
]

export function resumeCommand({
  config,
  request,
}: Pick<BatchRequest, 'config' | 'request'>): string {
  const quote = (value: string) =>
    /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`
  const args = ['pair-cli']
  const option = (flag: string, value: string | number | undefined) => {
    if (value !== undefined) args.push(flag, quote(String(value)))
  }
  if (request.factory !== undefined) {
    const { line, file, overrides } = request.factory
    args.push('factory', 'run', quote(line))
    option('--factory', file)
    option('--parallel', overrides.parallel)
    option('--max-duration', overrides.maxDuration)
    option('--token-budget', overrides.tokenBudget)
    option('--stop-grace', overrides.stopGrace)
    return args.join(' ')
  }
  const [before, after] = workflowArgument(request.name, quote(request.name))
  args.push('run', ...before)
  option('--card', request.cards?.join(','))
  option('--root', request.root)
  option('--filter', request.filter)
  option('--assignee', request.assignee)
  option('--status', request.status)
  option('--parallel', request.parallel)
  option('--run-id', request.runId)
  option('--config', request.config)
  option('--config-override', request.configOverride)
  for (const [flag, value] of paramOptions(request)) option(flag, value)
  if (request.reconfigure) args.push('--reconfigure')
  option('--cwd', config.cwd)
  option('--engine', config.engine)
  option('--iteration-timeout', config.iterationTimeoutSeconds)
  option('--idle-timeout', config.idleTimeoutSeconds)
  args.push(...configFlags(config))
  args.push(...after)
  return args.join(' ')
}

function printResumeInstructions(input: BatchRequest): void {
  console.log('  Resume parked and waiting cards by repeating this command without --restart.')
  console.log(`  ${resumeCommand(input)}`)
  if (input.request.factory?.overrides.stopAt !== undefined)
    console.log(
      '  Add --stop-at with a new future timestamp to set a deadline for the resumed run.',
    )
}

function reportApprovalDependencies(
  fs: Services['fs'],
  plan: Plan,
  cards: readonly BatchOutcome[],
) {
  const { summary } = plan
  const graph = dependencyGraph(plan.selected)
  for (const parked of cards.filter(card => card.outcome === 'parked')) {
    const runDir = join(dirname(dirname(summary)), plan.runId(parked.id))
    const saved = savedWorkflow({ card: parked.id, restart: false }, runDir, fs)
    if (!saved || !stoppedApproval(saved.workflow, saved.state)) continue
    const waiting = cards.filter(
      card => card.outcome === 'waiting' && graph.get(card.id)?.selected.includes(parked.id),
    ).length
    if (waiting) console.log(`  ${waiting} cards waiting for the approval of #${parked.id}.`)
  }
}

function writeSummary(input: BatchRequest, plan: Plan, cards: readonly BatchOutcome[]): number {
  const { fs } = input.services
  const verbose = input.config.verbose === true
  const { summary } = plan
  const totals: Partial<Record<Outcome, number>> = {}
  for (const result of cards) {
    totals[result.outcome] = (totals[result.outcome] ?? 0) + 1
    if (verbose) printOutcome(result)
  }
  fs.mkdirSync(dirname(summary), { recursive: true })
  const limits = input.services.limits?.finish()
  fs.writeFileSync(
    summary,
    `${JSON.stringify({ cards, totals, limits, rateLimitWaits: quotaWaits() }, null, 2)}\n`,
  )
  if (verbose) console.log(`  Summary: ${summary} · ${JSON.stringify(totals)}`)
  reportApprovalDependencies(fs, plan, cards)
  if (totals.waiting || totals.parked) {
    const parked = quotaPark()
    if (parked) console.log(`  Run: parked — ${parked.message}`)
    printResumeInstructions(input)
  }
  return totals.failed ? 1 : 0
}

async function renderBatchCard(
  sink: ConsoleSink,
  card: WorkflowCard,
  launch: () => Promise<BatchOutcome>,
): Promise<BatchOutcome> {
  sink.event({ event: 'card-start', card: card.id, title: card.title })
  let ended = false
  const result = await inPooledCard(
    {
      onLine: (line, print) => print(`[${card.id}] ${line}`),
      onEvent: event => {
        if (event.event === 'card-end') ended = true
        sink.event(event)
      },
    },
    launch,
  ).catch((error: unknown) => {
    const status = error instanceof QuotaParkedError ? 'parked' : 'interrupted'
    sink.event({ event: 'card-end', card: card.id, status, reason: String(error) })
    throw error
  })
  if (!ended) {
    sink.event({
      event: 'card-end',
      card: card.id,
      status: result.checkpoint === undefined ? result.outcome : 'awaiting-human',
      ...(result.reason && { reason: result.reason }),
    })
  }
  return result
}

function renderUnstarted(
  sink: ConsoleSink,
  displayed: ReadonlySet<string>,
  cards: readonly BatchOutcome[],
) {
  for (const result of cards) {
    if (displayed.has(result.id)) continue
    sink.event({
      event: 'card-end',
      card: result.id,
      status: result.outcome,
      ...(result.reason && { reason: result.reason }),
    })
  }
}

function batchLauncher(
  input: BatchRequest,
  plan: Plan,
  sink: ConsoleSink,
  {
    releases,
    checkpoint,
  }: { releases: Set<() => void>; checkpoint: ReturnType<typeof watchBatchCheckpoints> },
) {
  const { config, request, services } = input
  const { prior, runId } = plan
  const displayed = new Set<string>()
  const launch = (card: WorkflowCard) =>
    renderBatchCard(sink, card, async () => {
      displayed.add(card.id)
      // Once: a later relaunch by polling is not an automatic resume.
      const live = plan.resumed.get(card.id)
      plan.resumed.delete(card.id)
      const run = {
        ...request,
        card: card.id,
        runId: runId(card.id),
        restart: request.restart && !checkpoint.resumed.has(card.id),
      }
      const exit = await handleWorkflowRun(config, run, services, {
        card,
        autoResume: live !== undefined && !checkpoint.resumed.has(card.id),
        report: result => prior.set(card.id, result),
        recordSpend: input.recordSpend,
        releases,
        watch: checkpoint.watch,
      })
      return prior.get(card.id) ?? { id: card.id, outcome: exit === 0 ? 'done' : 'failed' }
    })
  return { launch, displayed }
}

function observeExternalStep(
  fs: Services['fs'],
  sink: ConsoleSink,
  id: string,
  checkpoint: NonNullable<BatchOutcome['observedCheckpoint']>,
) {
  const state = savedRunState({ card: id, restart: false }, checkpoint.runDir, fs)
  const running = Object.entries(state?.steps ?? {}).find(
    ([step, record]) => record.state === 'running' && state?.loops?.[step] === undefined,
  )?.[0]
  if (running === undefined || running === checkpoint.runningStep) return
  if (checkpoint.runningStep === undefined) sink.event({ event: 'card-start', card: id })
  checkpoint.runningStep = running
  sink.event({ event: 'stage', card: id, stage: running })
}

function externallyExhausted(saved: ReturnType<typeof savedWorkflow>, step: string) {
  if (!saved) return undefined
  const stopped = stoppedLoop(saved.workflow, saved.state)
  if (stopped?.run !== 'parked') return undefined
  const last = saved.state.steps[step]
  return {
    status: 'awaiting-human',
    reason: saved.state.steps[stopped.step.id]?.summary ?? 'loop exhausted',
    ...(last?.state === 'failed' && {
      note: `last step failed — ${last.summary ?? last.reason ?? 'unknown reason'}`,
    }),
  }
}

function externalStopped(saved: ReturnType<typeof savedWorkflow>, stepId: string) {
  const step = saved?.state.steps[stepId]
  if (!step || step.state === 'running' || step.state === 'pending')
    return { status: 'interrupted', reason: 'worker exited before settling the step' }
  const reason = step.summary ?? step.reason ?? ''
  if (step.reason === ENGINE_CREDITS_EXHAUSTED) return { status: 'paused', reason }
  return { status: step.state === 'failed' ? 'failed' : 'awaiting-human', reason }
}

export function refreshCompletedCard(
  fs: Services['fs'],
  sink: ConsoleSink,
  result: BatchOutcome,
): BatchOutcome | undefined {
  const checkpoint = result.observedCheckpoint
  if (checkpoint === undefined) return undefined
  const version = checkpointVersion(fs, checkpoint.runDir)
  if (version === checkpoint.version && checkpoint.runningStep === undefined) return undefined
  const lock = acquireRunLock(checkpoint.runDir)
  if (lock.kind !== 'acquired') {
    observeExternalStep(fs, sink, result.id, checkpoint)
    return undefined
  }
  try {
    checkpoint.version = version
    if (
      !completedRun(
        { files: fs, dir: checkpoint.runDir },
        { card: result.id, workflow: checkpoint.workflow },
      )
    ) {
      if (checkpoint.runningStep !== undefined) {
        const saved = savedWorkflow({ card: result.id, restart: false }, checkpoint.runDir, fs)
        const ending = externallyExhausted(saved, checkpoint.runningStep)
        const { note, ...status } = ending ?? {
          ...externalStopped(saved, checkpoint.runningStep),
          note: undefined,
        }
        if (note) sink.log(`[${result.id}]   Run: ${note}`)
        sink.event({ event: 'card-end', card: result.id, ...status })
        delete checkpoint.runningStep
      }
      return undefined
    }
    sink.event({ event: 'card-end', card: result.id, status: 'completed' })
    return { id: result.id, outcome: 'done' }
  } finally {
    lock.release()
  }
}

async function mayRetryCheckpoint(fs: Services['fs'], result: BatchOutcome): Promise<boolean> {
  const checkpoint = result.checkpoint ?? result.observedCheckpoint
  if (checkpoint === undefined) return false
  const version = checkpointVersion(fs, checkpoint.runDir)
  if (result.retryWhen === undefined && version === checkpoint.version) return false
  const lock = acquireRunLock(checkpoint.runDir)
  if (lock.kind !== 'acquired') return false
  try {
    if (result.retryWhen !== undefined) return await result.retryWhen()
    const saved = savedWorkflow({ card: result.id, restart: false }, checkpoint.runDir, fs)
    checkpoint.version = version
    return saved !== undefined && checkpointCanResume(saved.workflow, saved.state)
  } finally {
    lock.release()
  }
}

function watchBatchCheckpoints(
  fs: Services['fs'],
  prior: Map<string, BatchOutcome>,
  intervalMs: number,
  sink: ConsoleSink,
) {
  const resumed = new Set<string>()
  const watches = new Map<string, () => void>()
  const watch = (runDir: string): boolean => {
    if (watches.has(runDir)) return true
    const directory = batchWaitDirectory(runDir)
    fs.mkdirSync(directory, { recursive: true })
    const lock = acquireRunLock(directory)
    if (lock.kind !== 'acquired') return false
    watches.set(runDir, lock.release)
    return true
  }
  const approval = new WeakMap<BatchOutcome, boolean>()
  const polling: NonNullable<PoolInput<never, BatchOutcome>['polling']> = {
    intervalMs,
    watches: ({ checkpoint, observedCheckpoint }) =>
      checkpoint !== undefined || observedCheckpoint !== undefined,
    keepsAlive: result => {
      if (result.retryWhen !== undefined) return true
      if (result.checkpoint === undefined) return false
      if (!approval.has(result)) {
        const saved = savedWorkflow(
          { card: result.id, restart: false },
          result.checkpoint.runDir,
          fs,
        )
        approval.set(
          result,
          saved !== undefined && Boolean(stoppedApproval(saved.workflow, saved.state)),
        )
      }
      return !approval.get(result)
    },
    refresh: result => refreshCompletedCard(fs, sink, result),
    ready: async result => {
      if (!(await mayRetryCheckpoint(fs, result))) return false
      prior.delete(result.id)
      resumed.add(result.id)
      return true
    },
  }
  return { watch, polling, resumed, release: () => watches.forEach(release => release()) }
}

function schedulingOptions(
  { limit, readClosed, readMerged, readDependencies, retained }: Plan,
  polling: NonNullable<PoolInput<never, BatchOutcome>['polling']>,
  intervalMs: number,
  sink: ConsoleSink,
) {
  return {
    limit,
    polling,
    refreshDependencies: readDependencies,
    ...(readClosed && {
      external: {
        intervalMs,
        readClosed,
        readMerged,
        retained,
        onClosed: id => sink.event({ event: 'card-end', card: id, status: 'completed' }),
      } satisfies ExternalDependencies,
    }),
  }
}

/** An ineligible card names the other selected runs that are still going. */
function withContinuing(sink: ConsoleSink, { selected, prior }: Plan): ConsoleSink {
  return {
    ...sink,
    event(event, iteration) {
      const { card, eligibility } = event
      const others =
        eligibility?.outcome === 'ineligible'
          ? selected.map(({ id }) => id).filter(id => id !== card && !prior.has(id))
          : []
      sink.event(
        others.length === 0
          ? event
          : { ...event, eligibility: { ...eligibility!, continues: others } },
        iteration,
      )
    },
  }
}

function batchSink({ config, services }: BatchRequest, plan: Plan, workflow: string): ConsoleSink {
  const renderer = createConsoleSink({
    out: process.stdout,
    err: process.stderr,
    mode: config.output ?? 'live',
    color: config.noColor !== true && process.env['NO_COLOR'] === undefined,
    plain: config.verbose !== true,
  })
  const runs = dirname(dirname(plan.summary))
  return withRunProgress(withContinuing(renderer, plan), config.output, services.fs, card =>
    plan.prior.has(card) || plan.selected.some(candidate => candidate.id === card)
      ? { dir: join(runs, plan.runId(card)), workflow }
      : undefined,
  )
}

// Save selection before a card advances past its original status filter.
function saveMembership(
  fs: Services['fs'],
  selected: Plan['selected'],
  members: Plan['members'],
  prior: Plan['prior'],
) {
  for (const { id } of selected) {
    const paths = members.get(id)
    if (paths !== undefined && prior.get(id)?.outcome !== 'failed')
      for (const member of paths) fs.mkdirSync(member, { recursive: true })
  }
}

async function driveBatch(input: BatchRequest, plan: Plan, workflow: string): Promise<number> {
  if (input.registerInterruptCleanup !== undefined && isInterrupted()) return 1
  const { services } = input
  const { selected, prior, excluded, members } = plan
  const intervalMs = 1000 * checkpointPollSeconds()
  saveMembership(services.fs, selected, members, prior)
  const releases = new Set<() => void>()
  const pending = new Set(selected.filter(({ id }) => !prior.has(id)).map(({ id }) => id))
  const times = await resumeTimes(plan.resumed, pending)
  const { now, sleep } = plan.backoff
  for (const [id, at] of times)
    if (at > now())
      console.log(`  #${id}: waiting for a new attempt at ${new Date(at).toISOString()}`)
  const delay = { until: ({ id }: Schedulable) => times.get(id), now, sleep }
  const sink = batchSink(input, plan, workflow)
  const checkpoint = watchBatchCheckpoints(services.fs, prior, intervalMs, sink)
  const restore = routeConsoleTo(sink)
  const { launch, displayed } = batchLauncher(input, plan, sink, { releases, checkpoint })
  const cleanup = () => {
    releases.forEach(release => release())
    checkpoint.release()
  }
  const run = async () => {
    const cards = [
      ...(await scheduleWorkflowCards(
        selected,
        {
          ...schedulingOptions(plan, checkpoint.polling, intervalMs, sink),
          delay,
          limits: services.limits,
        },
        prior,
        launch,
      )),
      ...excluded,
    ]
    renderUnstarted(sink, displayed, cards)
    return writeSummary(input, plan, cards)
  }
  try {
    if (input.registerInterruptCleanup === undefined) return await whileInterruptible(cleanup, run)
    input.registerInterruptCleanup(cleanup)
    return await run()
  } finally {
    checkpoint.release()
    sink.finish()
    restore()
  }
}

function checkpointPollSeconds(): number {
  const seconds = Number(process.env['PAIR_CHECKPOINT_POLL_SECONDS'] ?? 30)
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 2_147_483)
    throw new Error(
      'PAIR_CHECKPOINT_POLL_SECONDS must be a positive integer within the timer range',
    )
  return seconds
}

async function confirmUnscopedBatch(plan: Awaited<ReturnType<typeof planBatch>>): Promise<boolean> {
  const cards = printSelectedCards(plan)
  if (cards.length === 0) return false
  if (!process.stdin.isTTY) {
    console.log('  Specify --card, --root or --filter to run without a terminal.')
    return false
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    if (!/^y(es)?$/i.test((await prompt.question('Run these cards? [y/N] ')).trim())) return false
  } finally {
    prompt.close()
  }
  return true
}

function printSelectedCards(plan: Plan) {
  const cards = plan.selected.filter(card => !plan.prior.has(card.id))
  console.log('  Selected cards:')
  for (const card of cards) console.log(`  #${card.id}: ${card.title}`)
  return cards
}

async function migratePriorBatch(
  plan: Awaited<ReturnType<typeof planBatch>>,
  config: RunCommandConfig,
  resolved: NonNullable<ReturnType<typeof resolveWorkflowDefinition>>,
  services: Services,
) {
  for (const [id, outcome] of plan.prior) {
    if (outcome.outcome === 'skipped')
      await migrateCompletedRunTelemetry(
        {
          files: services.fs,
          dir: join(resolved.main, '.pair/working/runs', plan.runId(id)),
        },
        config,
        resolved,
        id,
      )
  }
}

async function launchBatch(input: BatchRequest, plan: Plan, resolved: BatchDefinition) {
  const { config, request, services } = input
  if (request.factory !== undefined) {
    console.log(`Line: ${request.factory.line}`)
    console.log(`Parallel: ${plan.limit} (${plan.limitSource})`)
    if (printSelectedCards(plan).length === 0) console.log('  none selected')
  }
  const unscoped =
    request.factory === undefined &&
    request.cards === undefined &&
    request.root === undefined &&
    request.filter === undefined
  if (unscoped && !(await confirmUnscopedBatch(plan))) return 0
  await migratePriorBatch(plan, config, resolved, services)
  planningSignal(input.planningLimits)
  return driveBatch(input, unscoped ? { ...plan, excluded: [] } : plan, resolved.workflow.name)
}

function planningSignal(limits: Services['limits']): AbortSignal | undefined {
  const stopped = limits?.check()
  if (stopped) throw new RunLimitStop(stopped)
  return limits?.signal
}

async function planAndLaunchBatch(input: BatchRequest, resolved: BatchDefinition): Promise<number> {
  const plan = await planBatch(input, resolved)
  planningSignal(input.planningLimits)
  if (input.request.factory !== undefined && isInterrupted()) return 1
  for (const card of plan.selected) {
    if (card.uncertain) console.log(`  #${card.id}: unparsed dependency: ${card.uncertain}`)
  }
  if (input.config.dryRun) return previewBatch(plan)
  return launchBatch(input, plan, resolved)
}

async function runFactoryBatch(
  input: BatchRequest,
  resolved: BatchDefinition,
  { file, line, scheduled }: NonNullable<RunWorkflowBatch['factory']>,
): Promise<number> {
  const { cwd, main, project } = resolved
  const { fs } = input.services
  const workingArea = projectWorkingArea(fs, cwd, main, project)
  const at = { workingArea, file, line }
  const acquired = acquireCardLock({ workingArea, card: factoryLineKey(at) })
  if (acquired.kind === 'held') {
    if (scheduled !== undefined) {
      const reason = acquired.alive === true ? 'already running' : 'locked'
      await withFactoryRecordLock(at, () =>
        recordFactorySkip(fs, at, { at: new Date().toISOString(), reason }),
      )
      scheduled.report({ kind: 'skipped', reason })
      return 0
    }
    console.error(
      `  Line '${line}' is already running (PID ${acquired.pid ?? 'unknown'}, acquired ${acquired.since ?? 'unknown'}). Lock: ${acquired.path}`,
    )
    return 1
  }
  try {
    return await runRecordedFactoryBatch(input, resolved, at, acquired.lock.release)
  } finally {
    acquired.lock.release()
  }
}

async function claimFactoryStart(
  input: BatchRequest,
  at: Parameters<typeof recordFactoryStart>[1],
  setStarted: (started: ReturnType<typeof recordFactoryStart>) => void,
): Promise<boolean> {
  const scheduled = input.request.factory?.scheduled
  return withFactoryRecordLock(at, async () => {
    if (scheduled !== undefined) {
      const latest = Math.max(
        -Infinity,
        ...readFactoryStarts(input.services.fs, at).map(start => Date.parse(start.startedAt)),
      )
      const now = Date.now()
      const { stopAtMs } = input.config.limits ?? {}
      const due = latest < scheduled.at && now >= scheduled.at
      const expired = stopAtMs !== undefined && now >= stopAtMs
      if (!due || expired) {
        const reason = due ? 'missed' : 'not due'
        await recordFactorySkip(input.services.fs, at, {
          at: new Date().toISOString(),
          reason,
        })
        scheduled.report({ kind: 'skipped', reason })
        return false
      }
    }
    const started = recordFactoryStart(
      input.services.fs,
      at,
      scheduled === undefined ? 'manual' : 'scheduled',
    )
    setStarted(started)
    await started
    scheduled?.report({ kind: 'started' })
    return true
  })
}

async function runFactoryPlan(
  input: BatchRequest,
  resolved: BatchDefinition,
  finish: (result: FactoryStartResult) => Promise<void>,
): Promise<number> {
  let result: FactoryStartResult = 'failed'
  try {
    const exit = await planAndLaunchBatch(input, resolved)
    if (exit === 0) result = 'ok'
    return exit
  } catch (error) {
    if (!(error instanceof RunLimitStop)) throw error
    console.log(`  Run stopped: ${error.message}`)
    result = 'interrupted'
    return 1
  } finally {
    if (!isInterrupted()) await finish(result)
  }
}

function factorySpend(checkpoint: () => Promise<void>) {
  const cardIds = new Set<string>()
  const stepRanges = new Map<() => void, FactoryStepRange>()
  const pendingSpend = new Set<() => void>()
  const recordSpend: RecordFactorySpend = (card, capture) => {
    cardIds.add(card)
    if (capture === undefined) return undefined
    const collect = (): boolean => {
      const range = capture()
      if (range === undefined) return false
      const previous = stepRanges.get(finish)
      if (
        previous?.to === range.to &&
        previous.settledMs === range.settledMs &&
        range.durations?.every((ms, index) => ms === previous.durations?.[index])
      )
        return false
      stepRanges.set(finish, { card, ...range })
      return true
    }
    const finish = () => {
      if (pendingSpend.delete(finish)) collect()
    }
    pendingSpend.add(finish)
    return {
      checkpoint: async () => {
        if (pendingSpend.has(finish) && collect()) await checkpoint()
      },
      finish,
    }
  }
  return {
    cardIds,
    stepRanges,
    recordSpend,
    collectPending: () => pendingSpend.forEach(finish => finish()),
  }
}

function runRecordedFactoryBatch(
  input: BatchRequest,
  resolved: BatchDefinition,
  at: Parameters<typeof recordFactoryStart>[1],
  releaseLock: () => void,
): Promise<number> {
  let stopBatch: (() => void) | undefined
  let started: ReturnType<typeof recordFactoryStart> | undefined
  let finishing: Promise<void> | undefined
  const saveSpend = async (result?: FactoryStartResult) => {
    const save = await started
    if (save === undefined) return
    await withFactoryRecordLock(at, async () => {
      if (result === undefined && isInterrupted()) return
      await save(result, [...spend.cardIds], [...spend.stepRanges.values()])
    })
  }
  const spend = factorySpend(saveSpend)
  const batch: BatchRequest = {
    ...input,
    planningLimits:
      input.request.factory?.scheduled !== undefined && input.config.limits?.stopAtMs !== undefined
        ? input.services.limits
        : undefined,
    recordSpend: spend.recordSpend,
    registerInterruptCleanup: cleanup => {
      stopBatch = cleanup
    },
  }
  return whileInterruptible(
    async () => {
      try {
        // Capture in-flight cards while their locks still exclude other launchers.
        spend.collectPending()
        stopBatch?.()
      } finally {
        // An interrupt can arrive while the normal result is being written.
        await finishing?.catch(() => undefined)
        await saveSpend('interrupted').finally(releaseLock)
      }
    },
    async () => {
      const accepted = await claimFactoryStart(input, at, value => (started = value))
      if (!accepted) return 0
      if (isInterrupted()) return 1
      return runFactoryPlan(batch, resolved, result => (finishing = saveSpend(result)))
    },
  )
}

export async function handleWorkflowBatch(
  config: RunCommandConfig,
  request: RunWorkflowBatch,
  services: Services,
): Promise<number> {
  const run = { ...request, card: '' }
  const definition = resolveWorkflowDefinition(config, run, services, false)
  if (definition === undefined) return 1
  const resolved = usesTierLabels(definition, request)
    ? definition
    : configureWorkflowRun(config, run, services, definition)
  if (resolved === undefined) return 1
  const input = { config, request, services }
  return request.factory !== undefined && !config.dryRun
    ? runFactoryBatch(input, resolved, request.factory)
    : planAndLaunchBatch(input, resolved)
}

type Routing = Pick<BatchRequest, 'config' | 'services'> & { main: string; flags: Filter }

function configuredWorkflow(
  name: string,
  card: WorkflowCard,
  { config, services, flags }: Routing,
  resume = false,
) {
  const request = { name, card: card.id, restart: false, routedCard: card }
  const resolved = resolveWorkflowRun(config, request, services, { resume, card })
  if (resolved === undefined) throw new Error(`workflow-invalid: ${name}`)
  const workflow = resolved.workflow.select
  const configuration = resolved.configuration?.configuration.select
  return {
    request,
    selection: effectiveSelection(workflow, configuration, flags),
    unscoped: effectiveSelection(workflow, configuration),
  }
}

const mappedNames = (config: WorkflowsConfig = {}) =>
  Object.keys(config).filter(name => name !== 'default')

function mappedCard(found: WorkflowCard | undefined, names: string[], routing: Routing) {
  if (found?.error !== undefined) throw new Error(found.error)
  if (found === undefined || found.closed) return {}
  const { id } = found
  const { main, services, flags } = routing
  let excluded = false
  function trackExclusion(card: WorkflowCard, unscoped: Selection) {
    excluded ||= !matches(flags, card) && unscoped.accepts(card)
  }
  for (const name of names) {
    const pending = pendingWorkflowCard(found, {
      files: services.fs,
      dir: join(main, '.pair/working/runs', `${name}-${id}`),
      workflow: name,
      main,
    })
    if (pending === undefined) continue
    const candidate = configuredWorkflow(name, pending, routing, true)
    if (candidate.selection.accepts(pending)) return { selected: candidate }
    trackExclusion(pending, candidate.unscoped)
  }
  function* candidates(card: WorkflowCard) {
    for (const name of names) {
      const candidate = configuredWorkflow(name, card, routing)
      const error = selectionBoardError(card, candidate.selection)
      if (error !== undefined) throw new Error(error)
      trackExclusion(card, candidate.unscoped)
      yield candidate
    }
  }
  const selected = chooseWorkflow(candidates(found), found)
  return { selected, excluded }
}

function listAvailableWorkflows(
  config: RunCommandConfig,
  services: Services,
  main: string,
  card?: string,
) {
  const { fs } = services
  const cwd = workflowCwd(config, services)
  const project = loadConfigWithOverrides(fs, { projectRoot: cwd }).config
  const available = availableWorkflowNames(fs, main).map(name => {
    const source = locateWorkflow(fs, { cwd, main }, name)
    const errors = checkWorkflow(fs, project, { cwd, main }, source).errors
    return { name, errors }
  })
  console.log(
    `Available workflows:\n${available.map(({ name, errors }) => `  pair run ${name}${card ? ` --card ${card}` : ''}${errors.length ? ` — ${errors.map(formatError).join('; ')}` : ''}`).join('\n')}`,
  )
  return 0
}

function workflowCwd(config: RunCommandConfig, services: Services) {
  return resolve(config.cwd ?? services.fs.currentWorkingDirectory())
}

function routeUnnamed(
  config: RunCommandConfig,
  services: Services,
  workflow: unknown,
  main: string,
) {
  if (config.invocation.kind !== 'skill' || config.invocation.name !== undefined) return undefined
  if (typeof workflow === 'string')
    return handleWorkflowBatch(
      config,
      { name: workflow, restart: false, ...config.scope },
      services,
    )
  return listAvailableWorkflows(config, services, main)
}

function defaultCardRequest(
  workflow: string,
  card: string,
  found: WorkflowCard | undefined,
  flags: Filter,
) {
  return {
    name: workflow,
    card,
    restart: false,
    ...(found && { routedCard: found }),
    selectionFlags: flags,
  }
}

function shouldList(workflow: unknown, names: string[]) {
  return typeof workflow !== 'string' && names.length === 0
}

/** Explicitly named workflow mappings opt a project into routing a bare card to YAML. */
export async function handleMappedWorkflow(
  config: RunCommandConfig,
  services: Services,
): Promise<number | undefined> {
  const card = config.dispatch?.card
  const { fs } = services
  const cwd = workflowCwd(config, services)
  const project = loadConfigWithOverrides(fs, { projectRoot: cwd }).config
  const defaultWorkflow = project['defaultWorkflow']
  if (!card) return routeUnnamed(config, services, defaultWorkflow, mainCheckoutOrCwd(cwd))
  const names = mappedNames(project['workflows'] as WorkflowsConfig | undefined)
  const main = mainCheckoutOrCwd(cwd)
  if (shouldList(defaultWorkflow, names))
    return listAvailableWorkflows(config, services, main, card)
  const { cards, assignee } = await (services.deps.workflow?.readSelection ?? readWorkflowCards)(
    { fs, project, cwd, main },
    { cards: [card], ...config.scope },
  )
  const flags = flagsOf(config.scope, assignee)
  if (typeof defaultWorkflow === 'string')
    return await handleWorkflowRun(
      config,
      defaultCardRequest(defaultWorkflow, card, cards[0], flags),
      services,
    )
  const { selected, excluded } = mappedCard(cards[0], names, { main, config, services, flags })
  if (selected !== undefined)
    return await handleWorkflowRun(config, { ...selected.request, selectionFlags: flags }, services)
  if (excluded) {
    printOutcome({ id: card, outcome: 'not-applicable', reason: 'selection filter' })
    return 0
  }
  return listAvailableWorkflows(config, services, main, card)
}
