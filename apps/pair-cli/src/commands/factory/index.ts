import { join, resolve } from 'path'
import { detectRepoRoot, type FileSystemService } from '@pair/content-ops'
import {
  STEP_ID,
  factorySelectionFacts,
  parseConfiguration,
  selectFactoryCards,
  validateFactory,
  type FactoryFleet,
  type FactorySelection,
  type ResolvedFactoryLine,
} from '@pair/workflows'
import { loadConfigWithOverrides } from '#config'
import { getKnowledgeHubDatasetPath } from '#config/kb-resolver'
import { locateConfiguration } from '../run/workflow-configuration'
import { readWorkflowCards } from '../run/workflow-selection'
import { checkWorkflow, locateWorkflow, reportValidation } from '../run/workflow-source'

const FACTORIES_DIR = '.pair/adoption/tech/factories'
const FACTORY_EXAMPLES = '.pair/knowledge/guidelines/collaboration/automation/factory-examples'

export type FactoryCommandConfig = {
  readonly command: 'factory'
  readonly name: string
} & (
  | { readonly action: 'validate'; readonly json: boolean }
  | { readonly action: 'preview'; readonly line: string }
)

export const factoryCommandMetadata = {
  name: 'factory',
  description: 'Validate a factory or preview a line by name or file',
  usage: 'pair-cli factory <action> <name-or-file> [line] [--json]',
  examples: ['pair-cli factory validate starter', 'pair-cli factory preview starter delivery'],
  options: [
    { flags: '<action>', description: 'validate or preview' },
    { flags: '<name-or-file>', description: 'Adopted factory name or path to a factory file' },
    { flags: '[line]', description: 'Named line to preview' },
    { flags: '--json', description: 'Output the validated definition and resolved lines as JSON' },
  ],
  notes: ['Preview reads tracker cards and explains the selection without starting a line'],
} as const

export function parseFactoryCommand(
  options: { json?: boolean },
  [action, name, line]: readonly string[],
): FactoryCommandConfig {
  if (action === 'preview') {
    if (!name || !line) throw new Error('Expected pair-cli factory preview <name-or-file> <line>')
    if (options.json) throw new Error('--json is only available for factory validate')
    return { command: 'factory', action, name, line }
  }
  if (action !== 'validate' || !name || line !== undefined)
    throw new Error('Expected pair-cli factory validate <name-or-file> [--json]')
  return { command: 'factory', action, name, json: options.json === true }
}

function locateFactory(fs: FileSystemService, at: { cwd: string; main: string }, name: string) {
  const candidates = [resolve(at.cwd, name)]
  if (new RegExp(STEP_ID).test(name)) {
    const adopted = join(FACTORIES_DIR, `${name}.yaml`)
    const example = join(FACTORY_EXAMPLES, `${name}.yaml`)
    candidates.push(join(at.main, adopted), join(at.main, example))
    try {
      const dataset = getKnowledgeHubDatasetPath(fs)
      candidates.push(join(dataset, adopted), join(dataset, example))
    } catch {
      // A project can contain its own factory without a packaged knowledge base.
    }
  }
  const file = candidates.find(path => fs.existsSync(path) && fs.statSync(path).isFile())
  return file === undefined ? undefined : { file, text: fs.readFileSync(file) }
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

function printLine(name: string, line: ResolvedFactoryLine): void {
  console.log(`  ${name}:`)
  console.log(`    Workflow: ${line.workflow}`)
  console.log(`    Start rule: ${line.on}`)
  if (line.configuration !== undefined) console.log(`    Configuration: ${line.configuration}`)
  console.log(`    Selection: ${selectionText(line.selection)}`)
  console.log(`    Limits: ${JSON.stringify(line.limits) ?? 'none'}`)
  console.log(`    Fleet: ${fleetText(line.fleet)}`)
  for (const [step, { fleet }] of Object.entries(line.steps)) {
    console.log(`      ${step}: ${fleetText(fleet)}`)
  }
}

export async function readFactoryLineSelection(
  at: Parameters<typeof readWorkflowCards>[0],
  selection: FactorySelection,
) {
  const { cards } = await readWorkflowCards(at, { factoryFacts: factorySelectionFacts(selection) })
  const { selected, excluded } = selectFactoryCards(selection, cards)
  const titles = new Map(cards.map(({ id, title }) => [id, title]))
  return { selected, excluded: excluded.map(card => ({ ...card, title: titles.get(card.id) })) }
}

async function previewLine(
  at: Parameters<typeof readWorkflowCards>[0],
  name: string,
  selection: FactorySelection,
): Promise<number> {
  try {
    const { selected, excluded } = await readFactoryLineSelection(at, selection)
    console.log(`Line: ${name}`)
    console.log(`Selection: ${selectionText(selection)}`)
    console.log(`Selected (${selected.length}):`)
    for (const { id, title } of selected) {
      console.log(`  ${id} ${title || '(title unavailable)'} — matched selection`)
    }
    console.log(`Excluded (${excluded.length}):`)
    for (const { id, title, reason } of excluded) {
      console.log(`  ${id} ${title || '(title unavailable)'} — ${reason}`)
    }
    return 0
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

export async function handleFactoryCommand(
  config: FactoryCommandConfig,
  fs: FileSystemService,
): Promise<number> {
  const { name } = config
  const cwd = resolve(fs.currentWorkingDirectory())
  const main = (await detectRepoRoot(cwd, fs)) ?? cwd
  const at = { cwd, main }
  const source = locateFactory(fs, at, name)
  if (source === undefined) {
    console.error(
      `Factory '${name}' not found. Pass a file path or add ${FACTORIES_DIR}/${name}.yaml.`,
    )
    return 1
  }
  const project = loadConfigWithOverrides(fs, {
    projectRoot: main,
    skipBaseConfig: !fs.existsSync(join(fs.rootModuleDirectory(), 'config.json')),
  }).config
  const checked = validateFactory(source.text, source.file, {
    workflow(name) {
      return checkWorkflow(fs, project, at, locateWorkflow(fs, at, name))
    },
    configuration(name) {
      const file = locateConfiguration(fs, name, at)
      return file === undefined ? undefined : parseConfiguration(fs.readFileSync(file), file)
    },
  })
  reportValidation({ errors: checked.errors, warnings: [] })
  if (checked.factory === undefined) return 1
  const { factory, lines } = checked
  if (config.action === 'preview') {
    const line = Object.hasOwn(lines, config.line) ? lines[config.line] : undefined
    if (line === undefined) {
      console.error(`Unknown line '${config.line}' in factory ${source.file}.`)
      return 1
    }
    return previewLine({ fs, project, ...at }, config.line, line.selection)
  }
  if (config.json) {
    console.log(JSON.stringify({ definition: factory, lines }, null, 2))
    return 0
  }
  console.log(`Valid factory: ${source.file}`)
  console.log(`  Factory selection: ${selectionText(factory)}`)
  console.log(`  Default fleet: ${fleetText(factory.fleet)}`)
  for (const [name, line] of Object.entries(lines)) printLine(name, line)
  return 0
}
