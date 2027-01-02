import { join, resolve } from 'path'
import { detectRepoRoot, type FileSystemService } from '@pair/content-ops'
import {
  STEP_ID,
  completedRun,
  factorySelectionFacts,
  parseConfiguration,
  validateFactory,
  type Factory,
  type FactoryFleet,
  type FactorySelection,
  type FactorySkip,
  type ResolvedFactoryLine,
} from '@pair/workflows'
import { loadConfigWithOverrides } from '#config'
import { getKnowledgeHubDatasetPath } from '#config/kb-resolver'
import { showFactoryStatus } from './status'
import { tickFactory } from './tick'
import { installTimer, readTimerSettings, uninstallTimer } from './timer'
import type { EngineDefinition } from '../run/engines'
import { mainCheckoutOrCwd } from '../run/main-checkout'
import { projectWorkingArea } from '../run/run-context'
import { handleRunCommand } from '../run/handler'
import { parseRunCommand } from '../run/parser'
import { workflowScripts } from '../run/workflow-facts'
import { factoryCandidates } from '../run/workflow-batch'
import { resumedRun, type Resumed } from '../run/workflow-resume'
import { retryBackoff, workflowEngines } from '../run/workflow-host'
import { locateConfiguration } from '../run/workflow-configuration'
import { readWorkflowCards } from '../run/workflow-selection'
import { checkWorkflow, locateWorkflow, reportValidation } from '../run/workflow-source'

const FACTORIES_DIR = '.pair/adoption/tech/factories'
const FACTORY_EXAMPLES = '.pair/knowledge/guidelines/collaboration/automation/factory-examples'

type LineSource = 'project' | 'shipped'
type LocatedFactory = { path: string; source: LineSource }

type RunFlags = {
  readonly parallel: string | undefined
  readonly maxDuration: string | undefined
  readonly tokenBudget: string | undefined
  readonly stopAt: string | undefined
  readonly stopGrace: string | undefined
}

type FactoryRun = {
  readonly action: 'run'
  readonly name: string | undefined
  readonly line: string
  readonly dryRun: boolean
  readonly flags: RunFlags
}

type FactoryOptions = Partial<RunFlags> & {
  json?: boolean
  factory?: string
  dryRun?: boolean
  interval?: string
  starts?: string
}

type FactoryContext = Parameters<typeof readWorkflowCards>[0]

export type FactoryCommandConfig = { readonly command: 'factory' } & (
  | { readonly action: 'validate'; readonly name: string; readonly json: boolean }
  | { readonly action: 'preview'; readonly name: string; readonly line: string }
  | { readonly action: 'tick'; readonly name: string | undefined }
  | {
      readonly action: 'status'
      readonly name: string | undefined
      readonly starts: number
      readonly json: boolean
    }
  | {
      readonly action: 'install'
      readonly name: string | undefined
      readonly interval: number | undefined
    }
  | { readonly action: 'uninstall' }
  | {
      readonly action: 'scheduled'
      readonly name: string
      readonly line: string
      readonly at: number
      readonly stopAt?: string
    }
  | FactoryRun
)

export const factoryCommandMetadata = {
  name: 'factory',
  description: 'Validate a factory, preview or start a line, show status, or manage the timer',
  usage: 'pair-cli factory <action> [name-or-line] [line] [options]',
  examples: [
    'pair-cli factory validate default',
    'pair-cli factory preview default batch',
    'pair-cli factory run pr --dry-run',
    'pair-cli factory tick --factory demo',
    'pair-cli factory status --starts 3',
    'pair-cli factory install --interval 10',
    'pair-cli factory uninstall',
  ],
  options: [
    {
      flags: '<action>',
      description: 'validate, preview, run, tick, status, install or uninstall',
    },
    {
      flags: '[name-or-line]',
      description: 'Factory name or file for validate and preview, line for run',
    },
    { flags: '[line]', description: 'Named line to preview' },
    { flags: '--json', description: 'Output the factory definition or status as JSON' },
    {
      flags: '--factory <name-or-file>',
      description: 'Select a factory for run, tick, status or install',
    },
    { flags: '--starts <n>', description: 'Recent starts per line for status (default: 1)' },
    {
      flags: '--interval <minutes>',
      description: 'Minutes between ticks for install, from 1 to 59 (default: 5)',
    },
    { flags: '--dry-run', description: 'Resolve the line and preview cards without launching' },
    { flags: '--parallel <n>', description: 'Override the line’s parallelism' },
    { flags: '--max-duration <duration>', description: 'Override the line’s duration limit' },
    { flags: '--token-budget <n>', description: 'Override the line’s token budget' },
    { flags: '--stop-at <timestamp>', description: 'Stop launching at this ISO timestamp' },
    {
      flags: '--stop-grace <duration>',
      description: 'Interrupt running steps after this grace period',
    },
  ],
  notes: ['Preview reads tracker cards and explains the selection without starting a line'],
} as const

export function parseFactoryCommand(
  {
    json,
    factory,
    dryRun,
    interval,
    starts,
    parallel,
    maxDuration,
    tokenBudget,
    stopAt,
    stopGrace,
  }: FactoryOptions,
  [action, name, line]: readonly string[],
): FactoryCommandConfig {
  const flags = { parallel, maxDuration, tokenBudget, stopAt, stopGrace }
  if (action === 'status')
    return parseStatusOptions({ factory, starts, json }, [
      name,
      line,
      dryRun,
      interval,
      ...Object.values(flags),
    ])
  if (starts !== undefined) throw new Error('--starts is only available for factory status')
  if (action === 'install' || action === 'uninstall')
    return parseTimerAction(action, { factory, interval }, [
      name,
      line,
      json,
      dryRun,
      ...Object.values(flags),
    ])
  if (interval !== undefined) throw new Error('--interval is only available for factory install')
  if (action === 'tick' || action === '_scheduled')
    return parseTickAction(action, { json, factory, dryRun, flags }, name, line)
  if (action === 'run') {
    return parseFactoryRun({ json, factory, dryRun, flags }, name, line)
  }
  if ([factory, dryRun, ...Object.values(flags)].some(value => value !== undefined))
    throw new Error('Run options are only available for factory run')
  return parseFactoryInspection(action, name, line, json)
}

function parseStatusOptions(
  {
    factory,
    starts = '1',
    json,
  }: { factory: string | undefined; starts: string | undefined; json: boolean | undefined },
  others: readonly unknown[],
): FactoryCommandConfig {
  if (others.some(value => value !== undefined) || factory?.trim() === '')
    throw new Error('Expected factory status [--factory <name-or-file>] [--starts <n>] [--json]')
  if (!/^0*[1-9]\d*$/.test(starts)) throw new Error('--starts must be a positive integer')
  return {
    command: 'factory',
    action: 'status',
    name: factory,
    starts: Number(starts),
    json: json === true,
  }
}

function parseTimerAction(
  action: 'install' | 'uninstall',
  { factory, interval }: { factory: string | undefined; interval: string | undefined },
  others: readonly unknown[],
): FactoryCommandConfig {
  const unexpected = others.some(value => value !== undefined)
  if (action === 'uninstall') {
    if (unexpected || factory !== undefined || interval !== undefined)
      throw new Error('Expected pair-cli factory uninstall')
    return { command: 'factory', action }
  }
  if (unexpected || factory?.trim() === '')
    throw new Error(
      'Expected pair-cli factory install [--interval <minutes>] [--factory <name-or-file>]',
    )
  return { command: 'factory', action, name: factory, interval: parseInterval(interval) }
}

function parseInterval(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!/^([1-9]|[1-5]\d)$/.test(value))
    throw new Error('--interval must be a whole number of minutes from 1 to 59')
  return Number(value)
}

function parseTickAction(
  action: string,
  {
    json,
    factory,
    dryRun,
    flags,
  }: {
    json: boolean | undefined
    factory: string | undefined
    dryRun: boolean | undefined
    flags: RunFlags
  },
  name: string | undefined,
  line: string | undefined,
): FactoryCommandConfig {
  if (action === 'tick') return parseTickOptions({ json, factory, dryRun, flags }, name, line)
  if (action === '_scheduled' && process.send && name && line && factory) {
    const at = Number(line)
    if (!Number.isSafeInteger(at)) throw new Error('Invalid scheduled time')
    return {
      command: 'factory',
      action: 'scheduled',
      name: factory,
      line: name,
      at,
      ...(flags.stopAt && { stopAt: flags.stopAt }),
    }
  }
  throw new Error('Invalid scheduled action')
}

function parseTickOptions(
  {
    json,
    factory,
    dryRun,
    flags,
  }: {
    json: boolean | undefined
    factory: string | undefined
    dryRun: boolean | undefined
    flags: RunFlags
  },
  name: string | undefined,
  line: string | undefined,
): FactoryCommandConfig {
  if (
    name !== undefined ||
    line !== undefined ||
    json ||
    dryRun ||
    Object.values(flags).some(value => value !== undefined) ||
    factory?.trim() === ''
  )
    throw new Error('Expected factory tick [--factory <name-or-file>]')
  return { command: 'factory', action: 'tick', name: factory }
}

function parseFactoryRun(
  {
    json,
    factory,
    dryRun,
    flags,
  }: {
    json: boolean | undefined
    factory: string | undefined
    dryRun: boolean | undefined
    flags: RunFlags
  },
  name: string | undefined,
  line: string | undefined,
): FactoryCommandConfig {
  if (!name || line !== undefined) throw new Error('Expected pair-cli factory run <line>')
  if (json) throw new Error('--json is only available for factory validate and status')
  if (factory?.trim() === '') throw new Error('--factory was passed with an empty value')
  return {
    command: 'factory',
    action: 'run',
    name: factory,
    line: name,
    dryRun: dryRun === true,
    flags,
  }
}

function parseFactoryInspection(
  action: string | undefined,
  name: string | undefined,
  line: string | undefined,
  json: boolean | undefined,
): FactoryCommandConfig {
  if (action === 'preview') {
    if (!name || !line) throw new Error('Expected pair-cli factory preview <name-or-file> <line>')
    if (json) throw new Error('--json is only available for factory validate and status')
    return { command: 'factory', action, name, line }
  }
  if (action !== 'validate' || !name || line !== undefined)
    throw new Error('Expected pair-cli factory validate <name-or-file> [--json]')
  return { command: 'factory', action, name, json: json === true }
}

function factoryDirectories(fs: FileSystemService, main: string): string[] {
  const dirs = [join(main, FACTORIES_DIR), join(main, FACTORY_EXAMPLES)]
  try {
    const dataset = getKnowledgeHubDatasetPath(fs)
    dirs.push(join(dataset, FACTORIES_DIR), join(dataset, FACTORY_EXAMPLES))
  } catch {
    // A project can contain its own factory without a packaged knowledge base.
  }
  dirs.push(...['../../assets/factories', 'assets/factories'].map(dir => resolve(__dirname, dir)))
  return dirs
}

const isFile = (fs: FileSystemService, path: string) =>
  fs.existsSync(path) && fs.statSync(path).isFile()

function locateNamedFactory(
  fs: FileSystemService,
  at: { cwd: string; main: string },
  name: string,
): LocatedFactory {
  const given = resolve(at.cwd, name)
  const candidates = [given]
  if (new RegExp(STEP_ID).test(name))
    candidates.push(...factoryDirectories(fs, at.main).map(dir => join(dir, `${name}.yaml`)))
  const path = candidates.find(candidate => isFile(fs, candidate))
  if (path === undefined)
    throw new Error(
      `Factory '${name}' not found. Pass a file path or add ${FACTORIES_DIR}/${name}.yaml.`,
    )
  const own = path === given || path === join(at.main, FACTORIES_DIR, `${name}.yaml`)
  return { path, source: own ? 'project' : 'shipped' }
}

function locateFactory(
  fs: FileSystemService,
  at: { cwd: string; main: string },
  name?: string,
  noFallback = false,
): LocatedFactory | undefined {
  if (name !== undefined) return locateNamedFactory(fs, at, name)
  const adoptedDir = join(at.main, FACTORIES_DIR)
  const namePattern = new RegExp(STEP_ID)
  const adopted = fs.existsSync(adoptedDir)
    ? fs
        .readdirSync(adoptedDir)
        .filter(
          entry =>
            entry.isFile() &&
            entry.name.endsWith('.yaml') &&
            namePattern.test(entry.name.slice(0, -5)),
        )
        .map(entry => entry.name.slice(0, -5))
        .sort()
    : []
  if (adopted.length > 1)
    throw new Error(
      `Several factories are available. Use --factory to select one: ${adopted.join(', ')}.`,
    )
  if (adopted[0] !== undefined)
    return { path: join(adoptedDir, `${adopted[0]}.yaml`), source: 'project' }
  if (noFallback) return undefined
  const shipped = factoryDirectories(fs, at.main)
    .map(dir => join(dir, 'default.yaml'))
    .find(path => isFile(fs, path))
  if (shipped === undefined)
    throw new Error(`No factory found. Pass --factory <file> or add a factory in ${FACTORIES_DIR}.`)
  return { path: shipped, source: 'shipped' }
}

function selectionText({ criteria, exclusions, order, maximum }: FactorySelection): string {
  const selection = { criteria, exclusions, order, maximum }
  return Object.values(selection).every(value => value === undefined)
    ? 'default'
    : JSON.stringify(selection)
}

function fleetText(fleet: FactoryFleet | null | undefined): string {
  return fleet == null ? 'none' : JSON.stringify(fleet)
}

function printLine(name: string, line: ResolvedFactoryLine & { source: LineSource }): void {
  console.log(`  ${name}:`)
  console.log(`    Source: ${line.source}`)
  console.log(`    Workflow: ${line.workflow}`)
  console.log(`    Start rule: ${line.on}`)
  if (line.cron !== undefined) console.log(`    Cron: ${line.cron} (${line.timezone ?? 'local'})`)
  if (line.configuration !== undefined) console.log(`    Configuration: ${line.configuration}`)
  console.log(`    Selection: ${selectionText(line.selection)}`)
  console.log(`    Limits: ${JSON.stringify(line.limits) ?? 'none'}`)
  console.log(`    Fleet: ${fleetText(line.fleet)}`)
  for (const [step, { fleet }] of Object.entries(line.steps)) {
    console.log(`      ${step}: ${fleetText(fleet)}`)
  }
}

async function readFactoryLineSelection(
  at: FactoryContext,
  { selection, workflow }: ResolvedFactoryLine,
) {
  const main = mainCheckoutOrCwd(at.main)
  const runs = join(main, '.pair/working/runs')
  const factoryFacts = factorySelectionFacts(selection)
  if (at.fs.existsSync(runs) && !factoryFacts.includes('status')) factoryFacts.push('status')
  const { cards } = await readWorkflowCards(at, { factoryFacts })
  const run = (id: string) => ({
    files: at.fs,
    dir: join(runs, `${workflow}-${id}`),
    workflow,
    main,
  })
  const backoff = retryBackoff(at.project, { fs: at.fs, deps: {} })
  const resumed = new Map<string, Resumed>()
  for (const card of cards) {
    const live = resumedRun({}, card, run(card.id), backoff)
    if (live) resumed.set(card.id, live)
  }
  const { selected, prior, rejected } = factoryCandidates(selection, cards, {
    resumed,
    prior: new Map(),
    completed: ({ id }) => completedRun(run(id), { card: id, workflow }),
  })
  const titles = new Map(cards.map(({ id, title }) => [id, title]))
  const excluded = [...rejected, ...prior.values()].map(card => ({
    ...card,
    title: titles.get(card.id),
  }))
  return { selected: selected.filter(card => !prior.has(card.id)), excluded, resumed }
}

async function previewLine(
  at: FactoryContext,
  name: string,
  line: ResolvedFactoryLine,
): Promise<number> {
  try {
    const { selected, excluded, resumed } = await readFactoryLineSelection(at, line)
    console.log(`Line: ${name}`)
    console.log(`Selection: ${selectionText(line.selection)}`)
    console.log(`Selected (${selected.length}):`)
    for (const { id, title } of selected) {
      const reason = resumed.has(id)
        ? `resume unfinished ${line.workflow} run`
        : 'matched selection'
      console.log(`  ${id} ${title || '(title unavailable)'} - ${reason}`)
    }
    console.log(`Excluded (${excluded.length}):`)
    for (const { id, title, reason } of excluded) {
      console.log(`  ${id} ${title || '(title unavailable)'} - ${reason}`)
    }
    return 0
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

function resolveFactoryRun(config: FactoryRun, line: ResolvedFactoryLine, file: string) {
  const durationMinutes = line.limits?.['duration-minutes']
  const parallel = config.flags.parallel ?? line.limits?.parallel
  const maxDuration =
    config.flags.maxDuration ?? (durationMinutes === undefined ? undefined : `${durationMinutes}m`)
  const tokenBudget = config.flags.tokenBudget ?? line.limits?.['token-budget']
  const run = parseRunCommand(
    {
      ...config.flags,
      parallel,
      maxDuration,
      tokenBudget,
      config: line.configuration,
      dryRun: config.dryRun,
    },
    [line.workflow],
  )
  return { run, file, line: config.line, selection: line.selection, maxDuration, tokenBudget }
}

function sourceOf(flag: unknown, line: unknown, fallback = 'default'): string {
  if (flag !== undefined) return 'flag'
  if (line !== undefined) return 'line'
  return fallback
}

function limitText(value: string | number | undefined, flag: unknown): string {
  return value === undefined ? 'none' : `${value} (${sourceOf(flag, value)})`
}

function printFactoryRun(
  request: ReturnType<typeof resolveFactoryRun>,
  config: FactoryRun,
  line: ResolvedFactoryLine,
  configuredParallel: number | undefined,
) {
  const { run, file, maxDuration, tokenBudget } = request
  const {
    parallel,
    maxDuration: durationFlag,
    tokenBudget: budgetFlag,
    stopAt,
    stopGrace,
  } = config.flags
  const fallback = configuredParallel === undefined ? 'default' : 'configuration'
  const parallelSource = sourceOf(parallel, line.limits?.parallel, fallback)
  console.log(`Factory: ${file}`)
  console.log(`Workflow: ${line.workflow}`)
  if (run.dryRun)
    console.log(
      `Parallel: ${run.workflowBatch?.parallel ?? configuredParallel ?? 1} (${parallelSource})`,
    )
  console.log(`Max duration: ${limitText(maxDuration, durationFlag)}`)
  console.log(`Token budget: ${limitText(tokenBudget, budgetFlag)}`)
  console.log(`Stop at: ${limitText(stopAt, stopAt)}`)
  if (stopGrace !== undefined) console.log(`Stop grace: ${stopGrace} (flag)`)
  if (line.fleet !== null || Object.values(line.steps).some(step => step.fleet !== null))
    console.log('Fleet assignment: this manual run stays on this machine.')
}

function readDefinition({ fs, project, ...at }: FactoryContext, file: string) {
  const configurationParallelism = new Map<string, number>()
  const checked = validateFactory(fs.readFileSync(file), file, {
    workflow(name) {
      return checkWorkflow(fs, project, at, locateWorkflow(fs, at, name))
    },
    configuration(name) {
      const file = locateConfiguration(fs, name, at)
      if (file === undefined) return undefined
      const parsed = parseConfiguration(fs.readFileSync(file), file)
      const parallel = parsed.configuration?.parallel
      if (parallel !== undefined) configurationParallelism.set(name, parallel)
      return parsed
    },
  })
  reportValidation({ errors: checked.errors, warnings: [] })
  return { checked, configurationParallelism }
}

function factoryRunConfig(
  config: FactoryRun | Extract<FactoryCommandConfig, { action: 'scheduled' }>,
): FactoryRun {
  return config.action === 'scheduled'
    ? {
        action: 'run',
        name: config.name,
        line: config.line,
        dryRun: false,
        flags: {
          parallel: undefined,
          maxDuration: undefined,
          tokenBudget: undefined,
          stopAt: config.stopAt,
          stopGrace: config.stopAt === undefined ? undefined : '0s',
        },
      }
    : config
}

function scheduledFactory(
  config: FactoryRun | Extract<FactoryCommandConfig, { action: 'scheduled' }>,
) {
  return config.action === 'scheduled'
    ? {
        scheduled: {
          at: config.at,
          report: (
            outcome: { kind: 'started' } | { kind: 'skipped'; reason: FactorySkip['reason'] },
          ) => process.send?.(outcome, () => {}),
        },
      }
    : {}
}

async function handleFactoryLine(
  context: FactoryContext,
  config: Extract<FactoryCommandConfig, { action: 'preview' | 'run' | 'scheduled' }>,
  {
    file,
    lines,
    configurationParallelism,
  }: {
    file: string
    lines: Readonly<Record<string, ResolvedFactoryLine>>
    configurationParallelism: ReadonlyMap<string, number>
  },
): Promise<number> {
  const line = Object.hasOwn(lines, config.line) ? lines[config.line] : undefined
  if (line === undefined) {
    console.error(`Unknown line '${config.line}' in factory ${file}.`)
    if (config.action === 'run') console.error(`Available lines: ${Object.keys(lines).join(', ')}`)
    return 1
  }
  if (config.action === 'preview') return previewLine(context, config.line, line)
  const runConfig = factoryRunConfig(config)
  const request = resolveFactoryRun(runConfig, line, file)
  const parallel =
    line.configuration === undefined ? undefined : configurationParallelism.get(line.configuration)
  printFactoryRun(request, runConfig, line, parallel)
  if (request.run.dryRun) return previewLine(context, request.line, line)
  const { run, selection } = request
  const batch = run.workflowBatch
  if (batch === undefined) throw new Error(`Expected a workflow batch for line '${config.line}'`)
  const parallelSource: 'flag' | 'line' = runConfig.flags.parallel !== undefined ? 'flag' : 'line'
  const factory = {
    file,
    line: config.line,
    selection,
    overrides: runConfig.flags,
    ...scheduledFactory(config),
    ...(batch.parallel !== undefined && { parallelSource }),
  }
  return handleRunCommand({ ...run, workflowBatch: { ...batch, factory } }, context.fs)
}

function printDefinition(
  { path: file, source }: LocatedFactory,
  factory: Factory,
  resolved: Readonly<Record<string, ResolvedFactoryLine>>,
  json: boolean,
): number {
  const lines = Object.fromEntries(
    Object.entries(resolved).map(([name, line]) => [name, { ...line, source }]),
  )
  if (json) {
    console.log(JSON.stringify({ definition: factory, lines }, null, 2))
    return 0
  }
  console.log(`Valid factory: ${file}`)
  console.log(`  Factory selection: ${selectionText(factory)}`)
  console.log(`  Default fleet: ${fleetText(factory.fleet)}`)
  for (const [name, line] of Object.entries(lines)) printLine(name, line)
  return 0
}

type DefinitionCommand = Exclude<FactoryCommandConfig, { action: 'uninstall' }>

function openFactory(
  config: DefinitionCommand,
  fs: FileSystemService,
  { cwd, root }: { cwd: string; root: string },
) {
  const installs = config.action === 'install'
  const main = installs ? mainCheckoutOrCwd(root) : root
  const at = { cwd: installs ? main : cwd, main }
  const timer = installs ? readTimerSettings(main, config.interval, config.name) : undefined
  const name = config.name ?? timer?.factory
  const located = locateFactory(fs, at, name, installs || config.action === 'tick')
  if (located === undefined) return undefined
  const inspects = config.action === 'validate' || config.action === 'preview'
  const project = loadConfigWithOverrides(fs, {
    projectRoot: main,
    skipBaseConfig: !fs.existsSync(join(fs.rootModuleDirectory(), 'config.json')),
  }).config
  return {
    file: inspects ? located.path : fs.realpathSync(located.path),
    located,
    context: { fs, project, ...at },
    timer,
    workingArea: (checkout = mainCheckoutOrCwd(main)) =>
      projectWorkingArea(fs, main, checkout, project),
  }
}

function missingFactory(config: DefinitionCommand): number {
  if (config.action === 'install') throw new Error(`No factory found. Add one in ${FACTORIES_DIR}.`)
  return 0
}

/** The engines of the lines `tick` can start. */
function timerEngines(
  { fs, main }: FactoryContext,
  file: string,
  lines: Readonly<Record<string, ResolvedFactoryLine>>,
): EngineDefinition[] {
  const engines = new Map<string, EngineDefinition>()
  for (const [line, definition] of Object.entries(lines)) {
    if (definition.on !== 'schedule' || definition.cron === undefined) continue
    const scheduled = { command: 'factory', action: 'scheduled', name: file, line, at: 0 } as const
    const { run } = resolveFactoryRun(factoryRunConfig(scheduled), definition, file)
    const request = { ...run.workflowBatch!, card: '' }
    const launched = workflowEngines({ ...run, cwd: main }, request, fs)
    if (launched === undefined) throw new Error(`Line '${line}' cannot start; no timer installed.`)
    for (const engine of launched) engines.set(engine.id, engine)
  }
  return [...engines.values()]
}

async function handleDefinition(
  config: DefinitionCommand,
  fs: FileSystemService,
  at: { cwd: string; root: string },
): Promise<number> {
  const opened = openFactory(config, fs, at)
  if (opened === undefined) return missingFactory(config)
  const { file, located, context, timer, workingArea } = opened
  const { checked, configurationParallelism } = readDefinition(context, file)
  if (checked.factory === undefined) return 1
  if (config.action === 'install')
    return installTimer(
      fs,
      {
        root: at.root,
        main: context.main,
        workingArea: workingArea(),
        scripts: workflowScripts(fs, context.project, context.main),
        engines: timerEngines(context, file, checked.lines),
        factory: timer!.factory === undefined ? undefined : file,
      },
      timer!,
    )
  if (config.action === 'tick') return tickFactory(fs, file, checked.lines, workingArea())
  if (config.action === 'status') {
    const main = mainCheckoutOrCwd(at.root)
    return showFactoryStatus(
      fs,
      { file, main, workingArea: workingArea(main) },
      checked.lines,
      config,
    )
  }
  if (config.action === 'validate')
    return printDefinition(located, checked.factory, checked.lines, config.json)
  return handleFactoryLine(context, config, {
    file,
    lines: checked.lines,
    configurationParallelism,
  })
}

export async function handleFactoryCommand(
  config: FactoryCommandConfig,
  fs: FileSystemService,
): Promise<number> {
  try {
    const cwd = resolve(fs.currentWorkingDirectory())
    const root = (await detectRepoRoot(cwd, fs)) ?? cwd
    if (config.action === 'uninstall') return await uninstallTimer(fs, mainCheckoutOrCwd(root))
    return await handleDefinition(config, fs, { cwd, root })
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}
