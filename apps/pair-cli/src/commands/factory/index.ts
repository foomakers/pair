import { join, resolve } from 'path'
import { detectRepoRoot, type FileSystemService } from '@pair/content-ops'
import {
  STEP_ID,
  parseConfiguration,
  validateFactory,
  type FactoryFleet,
  type FactorySelection,
  type ResolvedFactoryLine,
} from '@pair/workflows'
import { loadConfigWithOverrides } from '#config'
import { getKnowledgeHubDatasetPath } from '#config/kb-resolver'
import { locateConfiguration } from '../run/workflow-configuration'
import { checkWorkflow, locateWorkflow, reportValidation } from '../run/workflow-source'

const FACTORIES_DIR = '.pair/adoption/tech/factories'
const FACTORY_EXAMPLES = '.pair/knowledge/guidelines/collaboration/automation/factory-examples'

export interface FactoryCommandConfig {
  readonly command: 'factory'
  readonly name: string
  readonly json: boolean
}

export const factoryCommandMetadata = {
  name: 'factory',
  description: 'Validate a factory by name or file',
  usage: 'pair-cli factory validate <name-or-file> [--json]',
  examples: ['pair-cli factory validate starter', 'pair-cli factory validate ./factory.yaml'],
  options: [
    { flags: '<action>', description: 'validate' },
    { flags: '<name-or-file>', description: 'Adopted factory name or path to a factory file' },
    { flags: '--json', description: 'Output the definition and resolved lines as JSON' },
  ],
  notes: ['Validation reads the factory and its references without starting a line'],
} as const

export function parseFactoryCommand(
  options: { json?: boolean },
  [action, name]: readonly string[],
): FactoryCommandConfig {
  if (action !== 'validate' || !name)
    throw new Error('Expected pair-cli factory validate <name-or-file>')
  return { command: 'factory', name, json: options.json === true }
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

export async function handleFactoryCommand(
  { name, json }: FactoryCommandConfig,
  fs: FileSystemService,
): Promise<number> {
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
  if (json) {
    console.log(JSON.stringify({ definition: factory, lines }, null, 2))
    return 0
  }
  console.log(`Valid factory: ${source.file}`)
  console.log(`  Factory selection: ${selectionText(factory)}`)
  console.log(`  Default fleet: ${fleetText(factory.fleet)}`)
  for (const [name, line] of Object.entries(lines)) printLine(name, line)
  return 0
}
