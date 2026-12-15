import { createHash } from 'crypto'
import { dirname, join, resolve } from 'path'
import type { FileSystemService } from '@pair/content-ops'
import {
  errorAt,
  formatError,
  parseParamsFile,
  parseStrict,
  readGateRegistry,
  readGateTargets,
  STEP_ID,
  validate,
  violations,
  type JsonSchema,
  type ParamSources,
  type Validation,
  type WorkflowError,
  type WorkflowSkillContext,
} from '@pair/workflows'
import type { Config } from '#registry'
import { getKnowledgeHubDatasetPath } from '#config/kb-resolver'
import { isSafePromptText } from './prompt-safety'
import { createSkillProbe, workflowDefaultSkill, workflowSkillProbe } from './skill-probe'
import { isEngineId, type EngineId } from './engines'
import { workflowScripts } from './workflow-facts'
import { canCommentOnCard } from './workflow-facts'
import { resolveEngine } from './resolve-engine'
import { withRunAgentRunner } from './run-context'

const WORKFLOWS_DIR = '.pair/adoption/tech/workflows'
const PROVIDERS_DIR = '.pair/adoption/tech/capability-providers'
export const KINDS_DIR = '.pair/adoption/tech/kinds'
const KIND_NAME = /^[a-z][a-z0-9-]*$/
const PORTABLE_QUICK =
  '.pair/knowledge/guidelines/collaboration/automation/workflow-examples/quick.yaml'
export const WAY_OF_WORKING = '.pair/adoption/tech/way-of-working.md'

function configuredSkillProbe(fs: FileSystemService, project: Config, cwd: string, id: EngineId) {
  const { engine } = withRunAgentRunner(resolveEngine({ flag: id }), project)
  return workflowSkillProbe(fs, project, cwd, engine)
}

export interface Located {
  readonly file: string
  readonly text: string
}

function isFile(fs: FileSystemService, path: string): boolean {
  return fs.existsSync(path) && fs.statSync(path).isFile()
}

export interface LocatedProviderMap {
  readonly name: string
  readonly file: string
  readonly source: 'project' | 'shipped'
  readonly sourceRoot: string
  readonly bindings: Readonly<
    Record<
      string,
      {
        readonly entryPoint: string
        readonly requestPrompt?: string
        readonly resultPrompt?: string
      }
    >
  >
}

export function bundledProviderAsset(fs: FileSystemService, name: string): string | undefined {
  return ['../../assets/capability-providers', 'assets/capability-providers']
    .map(directory => resolve(__dirname, directory, name))
    .find(file => isFile(fs, file))
}

function shippedProviderMap(fs: FileSystemService, name: string, relative: string) {
  let dataset: string | undefined
  try {
    dataset = getKnowledgeHubDatasetPath(fs)
  } catch {
    // The packaged dataset may be unavailable in this installation.
  }
  if (dataset !== undefined) {
    const file = join(dataset, relative)
    if (isFile(fs, file)) return { file, sourceRoot: dataset }
  }
  const file = bundledProviderAsset(fs, `${name}.yaml`)
  return file === undefined ? undefined : { file, sourceRoot: dirname(file) }
}

const providerMapSchema: JsonSchema = {
  type: 'object',
  required: ['bindings'],
  additionalProperties: false,
  properties: {
    version: { const: 1 },
    bindings: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        required: ['entryPoint'],
        additionalProperties: false,
        properties: {
          entryPoint: { type: 'string', pattern: '\\S' },
          requestPrompt: { type: 'string', pattern: '\\S' },
          resultPrompt: { type: 'string', pattern: '\\S' },
        },
      },
    },
  },
}

function readProviderMap(
  fs: FileSystemService,
  located: Omit<LocatedProviderMap, 'bindings'>,
): LocatedProviderMap {
  const { name, file } = located
  let text: string
  try {
    text = fs.readFileSync(file)
  } catch (cause) {
    throw new Error(
      `unreadable-provider-map '${name}' at ${JSON.stringify(file)}. Restore read access or select another map.`,
      { cause },
    )
  }
  const parsed = parseStrict(text, file)
  const syntaxLines = parsed.lines === undefined ? text.split(/\r?\n/) : []
  const errors =
    parsed.lines === undefined
      ? parsed.errors.map(error => {
          const line = syntaxLines[error.line - 1]?.trim()
          return error.problem === 'Map keys must be unique' && line
            ? { ...error, problem: `${error.problem} near ${JSON.stringify(line)}` }
            : error
        })
      : violations(providerMapSchema, parsed.value).map(found =>
          errorAt({ file, lines: parsed.lines }, found.path, found),
        )
  if (errors.length > 0)
    throw new Error(
      `invalid-provider-map '${name}': ${errors.map(formatError).join('\n')}. Correct the selected provider map.`,
    )
  const { bindings } = parsed.value as Pick<LocatedProviderMap, 'bindings'>
  return { ...located, bindings }
}

/** Load the winning file in full. Omitted slots are resolved separately by the caller. */
export function locateProviderMap(
  fs: FileSystemService,
  main: string,
  name: string,
  { shippedOnly = false } = {},
): LocatedProviderMap {
  if (!new RegExp(STEP_ID).test(name))
    throw new Error(
      `invalid-provider-name ${JSON.stringify(name)}. Select a name matching ${STEP_ID}.`,
    )

  const relative = join(PROVIDERS_DIR, `${name}.yaml`)
  const adopted = join(main, relative)
  if (!shippedOnly && isFile(fs, adopted))
    return readProviderMap(fs, { name, file: adopted, source: 'project', sourceRoot: main })

  const shipped = shippedProviderMap(fs, name, relative)
  if (shipped !== undefined) return readProviderMap(fs, { name, ...shipped, source: 'shipped' })

  const fix = shippedOnly
    ? `Restore ${relative} in the packaged knowledge hub dataset.`
    : `Add ${adopted} or select an existing provider map.`
  throw new Error(`provider-map-not-found '${name}'. ${fix}`)
}

/** A path if the argument is an existing file; else the adoption workflow; else the knowledge-base default. */
export function locateWorkflow(
  fs: FileSystemService,
  at: { readonly cwd: string; readonly main: string },
  name: string,
): Located {
  const adopted = join(at.main, WORKFLOWS_DIR, `${name}.yaml`)
  const candidates = [resolve(at.cwd, name), adopted]
  try {
    const dataset = getKnowledgeHubDatasetPath(fs)
    // The portable Quick fallback works without project gate targets.
    if (name === 'quick') candidates.push(join(dataset, PORTABLE_QUICK))
    candidates.push(join(dataset, WORKFLOWS_DIR, `${name}.yaml`))
  } catch {
    // no knowledge base beside this CLI: the two project locations are the only candidates
  }
  const file = candidates.find(path => isFile(fs, path))
  if (file === undefined)
    throw new Error(
      `workflow-not-found: '${name}' is neither a workflow file nor a workflow name — ` +
        `looked for ${candidates.join(', ')}. Pass the path of a file, or add ${adopted}.`,
    )
  return { file, text: fs.readFileSync(file) }
}

export function availableWorkflowNames(fs: FileSystemService, main: string): string[] {
  const dirs = [join(main, WORKFLOWS_DIR)]
  let quick = false
  try {
    const dataset = getKnowledgeHubDatasetPath(fs)
    dirs.push(join(dataset, WORKFLOWS_DIR))
    quick = fs.existsSync(join(dataset, PORTABLE_QUICK))
  } catch {
    // No packaged knowledge base.
  }
  return [
    ...new Set([
      ...(quick ? ['quick'] : []),
      ...dirs.flatMap(dir =>
        fs.existsSync(dir)
          ? fs
              .readdirSync(dir)
              .filter(entry => entry.isFile() && entry.name.endsWith('.yaml'))
              .map(entry => entry.name.slice(0, -5))
          : [],
      ),
    ]),
  ].sort()
}

/** The project kind file `<dir>/<name>.yaml`, when the name is a kind name and the file exists. */
export function readKindFile(
  fs: FileSystemService,
  dir: string,
  name: string,
): Located | undefined {
  const file = join(dir, `${name}.yaml`)
  return KIND_NAME.test(name) && isFile(fs, file)
    ? { file, text: fs.readFileSync(file) }
    : undefined
}

function projectKindNames(fs: FileSystemService, main: string): string[] {
  const dir = join(main, KINDS_DIR)
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter(entry => entry.isFile() && entry.name.endsWith('.yaml'))
        .map(entry => entry.name.slice(0, -5))
        .sort()
    : []
}

/** The project kinds a workflow may cite; each one read is recorded for the run to freeze and watch. */
function kindDependencies(
  fs: FileSystemService,
  main: string,
  record: {
    sources?: Record<string, string> | undefined
    kinds?: Record<string, Located> | undefined
  },
) {
  return {
    projectKindNames: projectKindNames(fs, main),
    projectKind: (name: string) => {
      const kind = readKindFile(fs, join(main, KINDS_DIR), name)
      if (kind === undefined) return undefined
      if (record.sources !== undefined)
        record.sources[kind.file] = createHash('sha256').update(kind.text).digest('hex')
      if (record.kinds !== undefined) record.kinds[name] = kind
      return kind
    },
  }
}

/** The `--param` and `--params-file` values of a request; a file that cannot be read or parsed is an error naming it. */
export function paramSources(
  fs: FileSystemService,
  cwd: string,
  request: { readonly params?: Readonly<Record<string, string>>; readonly paramsFile?: string },
): { sources: ParamSources; errors: WorkflowError[] } {
  const cli = request.params
  if (request.paramsFile === undefined) return { sources: { ...(cli && { cli }) }, errors: [] }
  const file = resolve(cwd, request.paramsFile)
  if (!isFile(fs, file))
    return {
      sources: {},
      errors: [
        {
          file,
          line: 1,
          key: '',
          problem: 'params file not found',
          fix: 'pass the path of a JSON or YAML file',
        },
      ],
    }
  const { values, errors } = parseParamsFile(fs.readFileSync(file), file)
  return { sources: { ...(cli && { cli }), ...(values && { file: values }) }, errors }
}

/** `checkWorkflow` with the request's `--param` and `--params-file` values; an unreadable file is the error. */
export function checkRequestedWorkflow(
  fs: FileSystemService,
  project: Config,
  at: Parameters<typeof checkWorkflow>[2] & { request: Parameters<typeof paramSources>[2] },
  source: { text: string; file: string },
): Validation {
  const given = paramSources(fs, at.cwd, at.request)
  return given.errors.length > 0
    ? { errors: given.errors, warnings: [] }
    : checkWorkflow(fs, project, { ...at, params: given.sources }, source)
}

export function checkWorkflow(
  fs: FileSystemService,
  project: Config,
  {
    cwd,
    main,
    sources,
    kinds,
    engine,
    params,
  }: {
    cwd: string
    main: string
    /** The values of the workflow's `params`. */
    params?: ParamSources
    sources?: Record<string, string>
    /** Receives the project kind files the workflow cites. */
    kinds?: Record<string, Located>
    engine?: EngineId
  },
  source: { text: string; file: string },
) {
  const registry = join(main, WAY_OF_WORKING)
  const registryText = fs.existsSync(registry) ? fs.readFileSync(registry) : ''
  return validate(source.text, source.file, {
    skillExists:
      engine === undefined
        ? createSkillProbe(fs, project, cwd, true)
        : configuredSkillProbe(fs, project, cwd, engine),
    deferSkillProbe: true,
    gateKeys: Object.keys(readGateRegistry(registryText)),
    gateTargets: Object.keys(readGateTargets(registryText)),
    launchInputs: ['card'],
    ...(params && { params }),
    isSafeText: isSafePromptText,
    canCommentOnCard: () => canCommentOnCard(() => workflowScripts(fs, project, cwd), cwd),
    availableWorkflows: availableWorkflowNames(fs, main),
    ...kindDependencies(fs, main, { sources, kinds }),
    resolveWorkflow: name => {
      try {
        const included = locateWorkflow(fs, { cwd, main }, name)
        if (sources !== undefined)
          sources[included.file] = createHash('sha256').update(included.text).digest('hex')
        return included
      } catch {
        return undefined
      }
    },
  })
}

export function workflowSkillContext(
  fs: FileSystemService,
  project: Config,
  cwd: string,
  at: Pick<WorkflowSkillContext, 'configuration' | 'engine'>,
): WorkflowSkillContext {
  const probes = new Map<EngineId, ReturnType<typeof workflowSkillProbe>>()
  return {
    ...at,
    isSafeText: isSafePromptText,
    defaultSkill: workflowDefaultSkill(fs, project, cwd),
    skillExists(name, engine) {
      if (!isEngineId(engine)) return false
      const probe = probes.get(engine) ?? configuredSkillProbe(fs, project, cwd, engine)
      probes.set(engine, probe)
      return probe(name)
    },
  }
}

export function reportValidation(checked: Pick<Validation, 'errors' | 'warnings'>): void {
  checked.warnings.forEach(warning => console.log(`  Warning: ${formatError(warning)}`))
  if (checked.errors.length === 0) return
  checked.errors.forEach(error => console.error(`  ${formatError(error)}`))
  console.error(`  Refused: ${String(checked.errors.length)} error(s); nothing was launched.`)
}
