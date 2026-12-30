import installerConfig from '../../../../apps/pair-cli/config.json'
import { basename, dirname, extname, join, resolve } from 'node:path'
import {
  checkAgainstEngines,
  checkWorkflowTiers,
  hasConfigurationTiers,
  isConfigurationPath,
  parseConfiguration,
  selectConfiguration,
  settingsFor,
  type Configuration,
  type EngineFacts,
  type ResolvedSettings,
  type WorkflowsConfig,
} from '../configuration'
import { list } from '../describe'
import { hashOf } from '../engine'
import { expandedWorkflowSource } from '../expand'
import { addressedSteps, formatError, type Step, type Workflow } from '../grammar'
import { interactiveOf, skillForStep, readGateRegistry, readGateTargets } from '../kinds'
import { checkWorkflowSkills, validate, type Validation } from '../validate'
import { canCommentOnCard } from '../worktree/session'
import { applyProjectConfig } from './project-config'
import {
  isFile,
  loadSessionProjectConfig,
  readOptional,
  readText,
  sessionFiles,
  yamlFiles,
} from './session-files'
import { engineSkillProbe } from './engine-skill-probe'
import { defaultSkillPaths, findDefaultSkill, skillsLayout } from './skill-paths'

const TECH = '.pair/adoption/tech'
const PORTABLE_QUICK =
  '.pair/knowledge/guidelines/collaboration/automation/workflow-examples/quick.yaml'

export const isSafeText = (value: string): boolean =>
  value.length > 0 &&
  value.length <= 200 &&
  !value.includes('`') &&
  !value.includes('$(') &&
  !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)

export interface Project {
  readonly cwd: string
  readonly main: string
  readonly scriptDir: string
}

const CATEGORIES = ['workflows', 'configurations'] as const

function directories(project: Project, category: (typeof CATEGORIES)[number]) {
  const dataset = resolve(project.scriptDir, '../../../..')
  return [
    { category, source: 'project' as const, directory: join(project.main, TECH, category) },
    // A bundle inside the dataset can read shipped defaults. An installed bundle must not borrow
    // adoption files from its own checkout when invoked from an isolated staging directory.
    ...(dataset !== project.main &&
    project.scriptDir === join(dataset, '.skills/capability/workflow/scripts')
      ? [{ category, source: 'shipped' as const, directory: join(dataset, TECH, category) }]
      : []),
  ]
}

export const workflowList = (project: Project) =>
  list(
    CATEGORIES.flatMap(category => directories(project, category)).map(entry => ({
      ...entry,
      files: yamlFiles(entry.directory),
    })),
  )

function namedCandidates(project: Project, category: (typeof CATEGORIES)[number], name: string) {
  return directories(project, category).flatMap(({ directory }) => [
    join(directory, `${name}.yaml`),
    join(directory, `${name}.yml`),
  ])
}

function sessionSkillConfig(root: string, fallback = root) {
  return (
    applyProjectConfig(sessionFiles, installerConfig, root) ??
    (fallback === root ? undefined : applyProjectConfig(sessionFiles, installerConfig, fallback)) ??
    installerConfig
  )
}

// The executing bundle identifies its own installation, including in a linked worktree.
function bundleLayout(project: Project) {
  const bundle = dirname(project.scriptDir)
  const installed = /^(?:(.+)-)?capability-workflow$/.exec(basename(bundle))
  return installed === null ? undefined : { target: dirname(bundle), prefix: installed[1] ?? '' }
}

function installedSkillPaths(project: Project, name: string, root = project.main) {
  const registry = skillsLayout(sessionSkillConfig(root, project.main))
  const bundle = bundleLayout(project)
  return defaultSkillPaths(
    sessionFiles,
    root,
    bundle ? [registry, { targets: [bundle.target], prefix: bundle.prefix }] : [registry],
    name,
  )
}

export function sessionDefaultSkill(project: Project, name: string): string | undefined {
  const root = project.cwd
  const registry = skillsLayout(sessionSkillConfig(root))
  return findDefaultSkill(
    isFile,
    root,
    defaultSkillPaths(sessionFiles, root, [registry], name),
    name,
  )
}

export function workflowScripts(project: Project): string {
  const candidates = [
    project.scriptDir,
    ...installedSkillPaths(project, 'pair-capability-workflow').map(dir => join(dir, 'scripts')),
  ]
  const scripts = candidates.find(dir =>
    ['workflow-facts.mjs', 'worktree.mjs'].every(file => isFile(join(dir, file))),
  )
  if (scripts === undefined)
    throw new Error(
      'skill-missing: declare the installed skills target in pair.config.json or install pair-capability-workflow',
    )
  return scripts
}

export function controlStateScript(project: Project): string {
  const candidates = [
    ...installedSkillPaths(project, 'pair-next').map(dir => join(dir, 'control-state.mjs')),
    resolve(project.scriptDir, '../../../next/control-state.mjs'),
  ]
  const script = candidates.find(isFile)
  if (script === undefined)
    throw new Error(
      'skill-missing: declare the installed skills target in pair.config.json or install pair-next with control-state.mjs',
    )
  return script
}

export const readAdoption = ({ main }: Project) =>
  readOptional(join(main, TECH, 'way-of-working.md')) ?? ''

export const workflowName = (source: string) => basename(source, extname(source))

function readWorkflowSource(project: Project, name: string) {
  const candidates = namedCandidates(project, 'workflows', name)
  if (name === 'quick') {
    const dataset = resolve(project.scriptDir, '../../../..')
    candidates.splice(2, 0, join(project.main, PORTABLE_QUICK))
    if (project.scriptDir === join(dataset, '.skills/capability/workflow/scripts'))
      candidates.splice(3, 0, join(dataset, PORTABLE_QUICK))
  }
  const file = [resolve(project.cwd, name), ...candidates].find(isFile)
  return file === undefined ? undefined : { file, text: readText(file) }
}

export function workflowDefinition(project: Project, name: string, engine?: string) {
  const digests: Record<string, string> = {}
  const locate = (source: string) => {
    const located = readWorkflowSource(project, source)
    if (located !== undefined) digests[located.file] = hashOf(located.text).slice('sha256:'.length)
    return located
  }
  const source = locate(name)
  if (source === undefined) throw new Error(`workflow-not-found: ${name}`)
  const adoption = readAdoption(project)
  const checked = validate(source.text, source.file, {
    skillExists: engineSkillProbe(sessionFiles, isFile, project.cwd, {
      config: sessionSkillConfig(project.cwd),
      engine,
    }),
    deferSkillProbe: true,
    gateKeys: Object.keys(readGateRegistry(adoption)),
    gateTargets: Object.keys(readGateTargets(adoption)),
    launchInputs: ['card'],
    isSafeText,
    projectRoot: project.main,
    readFile: path => {
      if (!isFile(path)) return undefined
      const text = readText(path)
      digests[path] = hashOf(text).slice('sha256:'.length)
      return text
    },
    canCommentOnCard: () => canCommentOnCard(() => workflowScripts(project), project.main),
    availableWorkflows: directories(project, 'workflows').flatMap(({ directory }) =>
      yamlFiles(directory).map(workflowName),
    ),
    resolveWorkflow: locate,
  })
  if (checked.workflow === undefined)
    throw new Error(`workflow-invalid: ${checked.errors.map(formatError).join('\n')}`)
  const workflow = checked.workflow
  return {
    workflow,
    source: expandedWorkflowSource(workflow, source),
    warnings: checked.warnings.map(formatError),
    digests,
    checkSkills: checked.checkSkills,
  }
}
export function checkSessionWorkflowSkills(
  project: Project,
  workflow: Workflow,
  {
    configuration,
    engine,
    checkSkills = context => checkWorkflowSkills(workflow, context),
  }: {
    configuration?: Configuration | undefined
    engine: string
    checkSkills?: Validation['checkSkills']
  },
): void {
  const config = sessionSkillConfig(project.cwd)
  const probes = new Map<string, ReturnType<typeof engineSkillProbe>>()
  const errors = checkSkills({
    configuration,
    engine,
    defaultSkill: name => sessionDefaultSkill(project, name),
    isSafeText,
    skillExists(name, stepEngine) {
      const probe =
        probes.get(stepEngine) ??
        engineSkillProbe(sessionFiles, isFile, project.cwd, {
          config,
          engine: stepEngine,
          activeClaudeSession: engine === 'claude',
        })
      probes.set(stepEngine, probe)
      return probe(name)
    },
  })
  if (errors.length) throw new Error(`workflow-invalid: ${errors.map(formatError).join('\n')}`)
}

export function sessionProjectSettings({ cwd, main }: Project) {
  return loadSessionProjectConfig(cwd) ?? loadSessionProjectConfig(main) ?? {}
}

export function workflowConfiguration(
  project: Project,
  input: { workflow: string; engine: string; flag?: string | undefined; labels: readonly string[] },
  config = sessionProjectSettings(project),
) {
  const { flag, workflow, labels } = input
  const workflows = config['workflows'] as WorkflowsConfig | undefined
  const locate = (name: string) =>
    (isConfigurationPath(name)
      ? [resolve(project.cwd, name)]
      : namedCandidates(project, 'configurations', name)
    ).find(isFile)
  const tierErrors = checkWorkflowTiers(workflows, name => locate(name) !== undefined)
  if (tierErrors.length) throw new Error(tierErrors.join('\n'))
  const choose = selectConfiguration({ ...input, workflows })
  if (choose === undefined) return undefined
  const file = locate(choose.name)
  if (file === undefined) throw new Error(`configuration-not-found: ${choose.name} (${choose.via})`)
  const parsed = parseConfiguration(readText(file), file)
  if (parsed.configuration === undefined)
    throw new Error(`configuration-invalid: ${parsed.errors.map(formatError).join('\n')}`)
  return {
    configuration: parsed.configuration,
    file,
    ...(flag === undefined && hasConfigurationTiers(workflows, workflow) && { cardLabels: labels }),
  }
}

// Only structural checks apply here. Engine availability and model catalogues belong to the runner.
const offlineFacts: EngineFacts = {
  known: () => true,
  installed: () => true,
  models: () => undefined,
  recognizesModel: () => true,
  supportsEffort: () => true,
}

export function checkWorkflowConfiguration(
  workflow: Workflow,
  selected: ReturnType<typeof workflowConfiguration>,
  engineFlag?: string,
): string[] {
  if (selected === undefined) return []
  const checked = checkAgainstEngines(selected.configuration, {
    file: selected.file,
    steps: addressedSteps(workflow),
    aliases: workflow.aliases,
    facts: offlineFacts,
    engineFlag,
  })
  if (checked.errors.length)
    throw new Error(`configuration-invalid: ${checked.errors.map(formatError).join('\n')}`)
  return checked.warnings.map(formatError)
}

export function effectiveSettings(
  configuration: Configuration | undefined,
  workflow: Workflow,
  step: Step,
  engine: string,
): Partial<ResolvedSettings> & { engine: string } {
  return configuration === undefined
    ? { engine }
    : settingsFor(configuration, step, workflow.aliases)
}

export function sessionInteractiveOf(step: Pick<Step, 'kind' | 'with' | 'interactive'>): boolean {
  return (
    (step.kind === 'refine-story' && step.with?.['mode'] !== 'autonomous') || interactiveOf(step)
  )
}

export function workflowSummary(
  project: Project,
  workflow: Workflow,
  configuration: Configuration | undefined,
  engine: string,
) {
  return {
    workflow: workflow.name,
    configuration: configuration?.name,
    steps: addressedSteps(workflow).flatMap(step => {
      if (step.kind === 'loop') return []
      const settings = effectiveSettings(configuration, workflow, step, engine)
      return [
        {
          id: step.id,
          kind: step.kind,
          skill: skillForStep(step, name => sessionDefaultSkill(project, name), settings.skill),
          interactive: sessionInteractiveOf(step),
          settings,
        },
      ]
    }),
  }
}
