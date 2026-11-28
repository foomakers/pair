import { createHash } from 'crypto'
import { dirname, join, resolve } from 'path'
import { createInterface } from 'node:readline/promises'
import {
  chooseWorkflow,
  completedRun,
  dependencyGraph,
  effectiveSelection,
  matches,
  orderCards,
  stoppedApproval,
  type CardSelection,
  type Filter,
  type WorkflowsConfig,
} from '@pair/workflows'
import { loadConfigWithOverrides } from '#config'
import { MACROSTATES } from './card-readiness'
import { mainCheckoutOrCwd } from './cycle-wiring'
import { isInterrupted, whileInterruptible } from './interrupt'
import { runPool } from './workflow-pool'
import { inPooledCard } from './pooled-card'
import { savedRunState, savedWorkflow } from './workflow-saved-state'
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
  handleWorkflowRun,
  migrateCompletedRunTelemetry,
  resolveWorkflowDefinition,
  resolveWorkflowRun,
  usesTierLabels,
  workflowConfiguration,
  type Services,
} from './workflow-host'
import type { RunCommandConfig, RunScopeOptions, RunWorkflowBatch } from './parser'

type Outcome = 'done' | 'failed' | 'parked' | 'waiting' | 'skipped' | 'not-applicable'
export interface BatchOutcome {
  readonly id: string
  readonly outcome: Outcome
  readonly lastStep?: string
  readonly reason?: string
  readonly skipReason?: 'card-held'
}

const isCompleted = (result: BatchOutcome | undefined) =>
  result?.outcome === 'done' || (result?.outcome === 'skipped' && result.skipReason !== 'card-held')

interface Schedulable {
  readonly id: string
  readonly prerequisites: readonly string[]
}

export async function scheduleWorkflowCards<T extends Schedulable>(
  cards: readonly T[],
  limit: number,
  prior: Map<string, BatchOutcome>,
  launch: (card: T) => Promise<BatchOutcome>,
): Promise<BatchOutcome[]> {
  const graph = dependencyGraph(cards)
  const blocked = (id: string) =>
    graph.get(id)?.selected.filter(dep => !isCompleted(prior.get(dep))) ?? []
  await runPool<T, BatchOutcome>({
    items: cards.filter(card => !prior.has(card.id)),
    limit,
    ready: card => blocked(card.id).length === 0,
    mayStart: () => !isInterrupted(),
    worker: async card => {
      const result = await launch(card)
      prior.set(card.id, result)
      return result
    },
    notStarted: ({ id }) => {
      const reason = isInterrupted()
        ? 'interrupted'
        : `waiting for ${blocked(id)
            .map(dep => `#${dep}`)
            .join(', ')}`
      const result = { id, outcome: 'waiting', reason } as const
      prior.set(id, result)
      return result
    },
    onWorkerError: ({ id }, error) => {
      const result = { id, outcome: 'failed', reason: (error as Error).message } as const
      prior.set(id, result)
      return result
    },
  })
  return cards.map(card => {
    const outcome = prior.get(card.id)!
    const outside = graph.get(card.id)?.outside ?? []
    if (outside.length === 0) return outcome
    const reason = [outcome.reason, `outside selection: ${outside.map(id => `#${id}`).join(', ')}`]
      .filter(Boolean)
      .join(' · ')
    return { ...outcome, reason }
  })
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
  readonly runId: (id: string) => string
  readonly summary: string
  readonly members: ReadonlyMap<string, string>
}

type BatchRequest = { config: RunCommandConfig; request: RunWorkflowBatch; services: Services }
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
        runId: request.runId,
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

function selectionScope(
  { request, services: { fs } }: BatchRequest,
  { main, workflow: { name: workflow, select } }: BatchDefinition,
  configured: CardSelection | undefined,
  flags: Filter,
) {
  const runs = join(main, '.pair/working/runs')
  const directoryOf = (scope: ReturnType<typeof selectedStatus>) =>
    summaryDirectory(request, runs, workflow, scope)
  const directory = directoryOf(selectedStatus(select, configured, flags))
  const summary = join(directory, 'summary.json')
  const members = new Map<string, string>()
  const previous = priorFromSummary(fs, summary)
  const completed = new Set(previous.filter(isCompleted).map(card => card.id))
  const parked = new Set(previous.filter(card => card.outcome === 'parked').map(card => card.id))
  const runId = batchRunId(request, workflow)
  const runOf = (id: string) =>
    request.restart ? undefined : { files: fs, dir: join(runs, runId(id)), workflow, main }
  const stateFor = ({ id, error }: WorkflowCard, cardSelection: CardSelection | undefined) => {
    const scope = selectedStatus(select, cardSelection, flags)
    const memberDirectory = scope && directoryOf(scope)
    const member = memberDirectory && memberPath(join(memberDirectory, 'members'), id)
    if (member !== undefined) members.set(id, member)
    const run = runOf(id)
    const done =
      error === undefined && run !== undefined && completedRun(run, { card: id, workflow })
    const pastStatus =
      run !== undefined &&
      member !== undefined &&
      retainedMember(fs, run, {
        id,
        workflow,
        member,
        completed: memberDirectory === directory && completed.has(id),
      })
    return { run, done, pastStatus }
  }
  return { summary, members, stateFor, parked }
}

const closedParked = (card: WorkflowCard, parked: Set<string>) =>
  card.closed && parked.has(card.id) && card.stateReason?.toUpperCase() !== 'COMPLETED'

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

async function planBatch(input: BatchRequest, resolved: BatchDefinition): Promise<Plan> {
  const {
    request,
    services: { fs, deps },
  } = input
  const { cards, assignee, readDependencies } = await (
    deps.workflow?.readSelection ?? readWorkflowCards
  )({ fs, ...resolved }, request)
  const { name: workflow, select } = resolved.workflow
  const runId = batchRunId(request, workflow)
  const tiered = usesTierLabels(resolved, request)
  // The fallback also carries batch-wide order and parallelism when it is available.
  const base = tiered ? batchConfiguration(input, resolved, runId).plan : resolved.configuration
  const configured = base?.configuration.select
  const flags = flagsOf(request, assignee)
  const invocationSelection = effectiveSelection(undefined, undefined, flags)
  const { stateFor, summary, members, parked } = selectionScope(input, resolved, configured, flags)
  const { order } = effectiveSelection(select, configured)
  const candidates = selectCards(cards, order, card => {
    if (closedParked(card, parked))
      return { id: card.id, outcome: 'parked', reason: 'closed without confirmed merge' }
    let cardSelection = configured
    if (tiered && !card.closed && card.error === undefined) {
      const outcome = batchConfiguration(input, resolved, runId, card)
      if (outcome.errors.length > 0) {
        // CLI flags still apply when the card's configuration cannot supply a selection.
        const scope = selectionOutcome(card, invocationSelection, stateFor(card, undefined))
        if (scope?.outcome === 'not-applicable') return scope
        return { id: card.id, outcome: 'failed', reason: outcome.errors.join(' · ') }
      }
      cardSelection = outcome.plan?.configuration.select
    }
    return restartOutcome(
      card,
      effectiveSelection(select, cardSelection, flags),
      stateFor(card, cardSelection),
      request.restart === true && parked.has(card.id),
    )
  })
  return {
    ...candidates,
    selected: await loadDependencies(candidates, readDependencies),
    limit: request.parallel ?? base?.configuration.parallel ?? 1,
    runId,
    summary,
    members,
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

function resumeCommand({ config, request }: BatchRequest): string {
  const quote = (value: string) =>
    /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`
  const [before, after] = workflowArgument(request.name, quote(request.name))
  const args = ['pair-cli', 'run', ...before]
  const option = (flag: string, value: string | number | undefined) => {
    if (value !== undefined) args.push(flag, quote(String(value)))
  }
  option('--card', request.cards?.join(','))
  option('--root', request.root)
  option('--filter', request.filter)
  option('--assignee', request.assignee)
  option('--status', request.status)
  option('--parallel', request.parallel)
  option('--run-id', request.runId)
  option('--config', request.config)
  option('--config-override', request.configOverride)
  if (request.reconfigure) args.push('--reconfigure')
  option('--cwd', config.cwd)
  option('--engine', config.engine)
  option('--iteration-timeout', config.iterationTimeoutSeconds)
  option('--idle-timeout', config.idleTimeoutSeconds)
  if (config.telemetry !== undefined) args.push(config.telemetry ? '--telemetry' : '--no-telemetry')
  if (config.approveProjectTrust) args.push('--approve-project-trust')
  if (config.approveIneligible) args.push('--approve-ineligible')
  if (config.output) args.push(`--${config.output}`)
  if (config.verbose) args.push('--verbose')
  if (config.noColor) args.push('--no-color')
  args.push(...after)
  return args.join(' ')
}

function writeSummary(input: BatchRequest, plan: Plan, cards: readonly BatchOutcome[]): number {
  const { fs } = input.services
  const { summary } = plan
  const totals: Partial<Record<Outcome, number>> = {}
  for (const result of cards) {
    totals[result.outcome] = (totals[result.outcome] ?? 0) + 1
    printOutcome(result)
  }
  fs.mkdirSync(dirname(summary), { recursive: true })
  fs.writeFileSync(summary, `${JSON.stringify({ cards, totals }, null, 2)}\n`)
  console.log(`  Summary: ${summary} · ${JSON.stringify(totals)}`)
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
  if (totals.waiting || totals.parked) {
    console.log('  Resume parked and waiting cards by repeating this command without --restart.')
    console.log(`  ${resumeCommand(input)}`)
  }
  return totals.failed ? 1 : 0
}

async function driveBatch(input: BatchRequest, plan: Plan): Promise<number> {
  const { config, request, services } = input
  const { selected, limit, prior, excluded, runId, members } = plan
  // Save selection membership before a card can advance past its original status filter.
  for (const { id } of selected) {
    const member = members.get(id)
    if (member !== undefined && prior.get(id)?.outcome !== 'failed')
      services.fs.mkdirSync(member, { recursive: true })
  }
  const releases = new Set<() => void>()
  const launch = (card: WorkflowCard): Promise<BatchOutcome> =>
    inPooledCard({ onLine: (line, print) => print(`[${card.id}] ${line}`) }, async () => {
      const run = { ...request, card: card.id, runId: runId(card.id) }
      const exit = await handleWorkflowRun(config, run, services, {
        card,
        report: result => prior.set(card.id, result),
        releases,
      })
      return prior.get(card.id) ?? { id: card.id, outcome: exit === 0 ? 'done' : 'failed' }
    })
  return await whileInterruptible(
    () => releases.forEach(release => release()),
    async () =>
      writeSummary(input, plan, [
        ...(await scheduleWorkflowCards(selected, limit, prior, launch)),
        ...excluded,
      ]),
  )
}

async function confirmUnscopedBatch(plan: Awaited<ReturnType<typeof planBatch>>): Promise<boolean> {
  const cards = plan.selected.filter(card => !plan.prior.has(card.id))
  console.log('  Selected cards:')
  for (const card of cards) console.log(`  #${card.id}: ${card.title}`)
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

function isUnscopedBatch(request: RunWorkflowBatch) {
  return request.cards === undefined && request.root === undefined && request.filter === undefined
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
  const plan = await planBatch(input, resolved)
  for (const card of plan.selected) {
    if (card.uncertain) console.log(`  #${card.id}: unparsed dependency: ${card.uncertain}`)
  }
  if (config.dryRun) return previewBatch(plan)
  const unscoped = isUnscopedBatch(request)
  if (unscoped && !(await confirmUnscopedBatch(plan))) return 0
  await migratePriorBatch(plan, config, resolved, services)
  return driveBatch(input, unscoped ? { ...plan, excluded: [] } : plan)
}

function legacyCycleRequested(config: RunCommandConfig): boolean {
  return [
    config.dispatch?.pr,
    config.profile,
    config.workflowConfig,
    config.autonomy,
    config.autonomous,
    config.eligibilityFilter,
    config.approveIneligible,
    config.dispatch?.tagsObserved,
    config.dispatch?.rounds,
    config.runSnapshot,
  ].some(Boolean)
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

function listAvailableWorkflows(fs: Services['fs'], main: string, card?: string) {
  const dir = join(main, '.pair/adoption/tech/workflows')
  const available = fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter(entry => entry.isFile() && /\.ya?ml$/.test(entry.name))
        .map(entry => entry.name.replace(/\.ya?ml$/, ''))
        .sort()
    : []
  console.log(
    `Available workflows:\n${available.map(name => `  pair run ${name}${card ? ` --card ${card}` : ''}`).join('\n')}`,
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
  return listAvailableWorkflows(services.fs, main)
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
  if (legacyCycleRequested(config)) return undefined
  const { fs } = services
  const cwd = workflowCwd(config, services)
  const project = loadConfigWithOverrides(fs, { projectRoot: cwd }).config
  const defaultWorkflow = project['defaultWorkflow']
  if (!card) return routeUnnamed(config, services, defaultWorkflow, mainCheckoutOrCwd(cwd))
  const names = mappedNames(project['workflows'] as WorkflowsConfig | undefined)
  const main = mainCheckoutOrCwd(cwd)
  if (shouldList(defaultWorkflow, names)) return listAvailableWorkflows(fs, main, card)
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
  return listAvailableWorkflows(fs, main, card)
}
