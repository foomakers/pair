import { decodeIncludedAlias } from '../expand'
import {
  addressedSteps,
  errorAt,
  includedAliasKeys,
  type Lines,
  type Step,
  type Workflow,
  type WorkflowError,
} from '../grammar'
import { interactiveOf, kindOf } from '../kinds'
import type { Configuration, Entry } from './schema'
import { isConfigurationPath } from './select'
import { settingsFor, settingsLayers } from './settings'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Numeric object keys can be enumerated ahead of other labels, breaking file order.
const INVALID_TIER_LABEL = /^\d+$|[\p{Cc}\p{Zl}\p{Zp}]/u

function checkTierReference(
  field: string,
  name: unknown,
  exists: (name: string) => boolean,
): string[] {
  if (typeof name !== 'string' || name.trim() === '' || isConfigurationPath(name))
    return [`${field}: expected a configuration name`]
  return exists(name) ? [] : [`configuration-not-found: ${field} refers to '${name}'`]
}

/** Check every tier and engine arm before the run selects a configuration. */
export function checkWorkflowTiers(
  workflows: unknown,
  exists: (name: string) => boolean,
): string[] {
  if (!isObject(workflows)) return []
  return Object.entries(workflows).flatMap(([workflow, mapping]) => {
    if (!isObject(mapping) || !Object.hasOwn(mapping, 'tiers')) return []
    const path = `workflows.${workflow}.tiers`
    if (!isObject(mapping['tiers'])) return [`${path}: expected a map of labels`]
    return Object.entries(mapping['tiers']).flatMap(([label, choice]) => {
      if (label === '' || label !== label.trim() || INVALID_TIER_LABEL.test(label))
        return [
          `${path}: invalid label ${JSON.stringify(label)}. Use a trimmed, single-line label with a nondigit and no control characters.`,
        ]
      const field = `${path}.${label}`
      return isObject(choice)
        ? Object.entries(choice).flatMap(([engine, name]) =>
            checkTierReference(`${field}.${engine}`, name, exists),
          )
        : checkTierReference(field, choice, exists)
    })
  })
}

/** What the host knows about its engines; the package holds no engine table. */
export interface EngineFacts {
  known(engine: string): boolean
  installed(engine: string): boolean
  /** The models the engine declares; `undefined`: it declares no list. */
  models(engine: string): readonly string[] | undefined
  /** Positive evidence from a non-exhaustive model cache. */
  recognizesModel?(engine: string, model: string): boolean
  supportsEffort(engine: string): boolean
}

export interface ConfigurationCheck {
  readonly errors: readonly WorkflowError[]
  readonly warnings: readonly WorkflowError[]
}

export interface CheckContext {
  readonly file: string
  readonly lines?: Lines
  readonly facts: EngineFacts
  /** The running workflow, with include provenance when available. */
  readonly workflow?: Workflow
  /** The steps to check when no workflow is supplied. */
  readonly steps?: readonly (Pick<Step, 'id' | 'alias' | 'interactive'> & {
    readonly kind?: Step['kind']
  })[]
  /** The aliases the running workflow declares, with its defaults. */
  readonly aliases?: Workflow['aliases']
  /** `--engine`, when passed. */
  readonly engineFlag?: string | undefined
}

const EFFORT_FORM = /^[a-z][a-z-]*$/
const MODEL_FORM = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/

type Path = (string | number)[]
type Issue = (path: Path, problem: string, fix: string) => WorkflowError
interface Found {
  readonly errors: WorkflowError[]
  readonly warnings: WorkflowError[]
}

interface Ctx {
  readonly facts: EngineFacts
  readonly at: Issue
}

/** What is wrong with `model` on `engine`, as an error or a warning. */
function modelIssue(model: string, engine: string, facts: EngineFacts) {
  const list = facts.models(engine)
  if (list === undefined && MODEL_FORM.test(model) && facts.recognizesModel?.(engine, model))
    return undefined
  if (list === undefined)
    return MODEL_FORM.test(model)
      ? {
          level: 'warnings' as const,
          problem: `${engine} declares no model list: '${model}' is not checked`,
          fix: 'none needed',
        }
      : {
          level: 'errors' as const,
          problem: `'${model}' is not a model id`,
          fix: 'write the real model id',
        }
  return list.includes(model)
    ? undefined
    : {
        level: 'errors' as const,
        problem: `model '${model}' is not one ${engine} declares`,
        fix: `use one of ${list.join(', ')}`,
      }
}

/** The model and effort of one entry, against what its engine declares. */
function checkEntry(path: Path, entry: Entry, engine: string, { facts, at }: Ctx): Found {
  const found: Found = { errors: [], warnings: [] }
  if (!facts.known(engine)) {
    found.errors.push(
      at([...path, 'engine'], `unknown engine '${engine}'`, 'use an engine this CLI supports'),
    )
    return found
  }
  const issue = entry.model === undefined ? undefined : modelIssue(entry.model, engine, facts)
  if (issue) found[issue.level].push(at([...path, 'model'], issue.problem, issue.fix))
  if (entry.effort !== undefined && !EFFORT_FORM.test(entry.effort))
    found.errors.push(
      at(
        [...path, 'effort'],
        `'${entry.effort}' is not an effort level`,
        'use a word like low, medium, high',
      ),
    )
  else if (entry.effort !== undefined && !facts.supportsEffort(engine))
    found.warnings.push(
      at([...path, 'effort'], `${engine} has no effort flag: the value is ignored`, 'remove it'),
    )
  return found
}

function includedAliasesOf({ aliases, steps, workflow }: CheckContext) {
  const keys = workflow?.[includedAliasKeys]
  // Frozen workflows have paths, but no declaration provenance. A loop's ordinary child
  // gains a slash only when addressed, so use the original ids to identify real includes.
  const ids =
    workflow?.steps.flatMap(step => [
      step.id,
      ...(step.steps ?? [])
        .filter(child => child.id.includes('/'))
        .map(child => `${step.id}/${child.id}`),
    ]) ?? steps?.map(step => step.id)
  return (keys ?? Object.keys(aliases ?? {})).flatMap(alias => {
    const included = decodeIncludedAlias(alias)
    if (included === undefined) return []
    const { prefix } = included
    if (keys === undefined) {
      const hasInclude = ids?.some(id => id.startsWith(prefix))
      const isLoop = workflow?.steps.some(step => step.kind === 'loop' && `${step.id}/` === prefix)
      const hasRootUse = steps?.some(step => step.alias === alias && !step.id.startsWith(prefix))
      if (!hasInclude || isLoop || hasRootUse) return []
    }
    return [{ alias, ...included }]
  })
}

type IncludedAliases = ReturnType<typeof includedAliasesOf>

function consumedAliasEntries(
  c: Configuration,
  [alias, entry]: [string, Entry],
  users: readonly Pick<Step, 'id' | 'alias'>[],
  aliases: Workflow['aliases'],
): [string, Entry][] {
  const consumed = new Map<string, Entry>()
  for (const step of users) {
    const engine = settingsFor(c, step, aliases).engine
    const layers = settingsLayers(c, step, aliases)
    for (const field of ['engine', 'model', 'effort'] as const) {
      const value = entry[field]
      const source = layers.find(([, layer]) => layer?.[field] !== undefined)
      if (value !== undefined && source?.[2] === alias) {
        consumed.set(engine, { ...consumed.get(engine), [field]: value })
      }
    }
  }
  return [...consumed]
}

function aliasChecks(
  c: Configuration,
  aliasEntry: [string, Entry],
  { steps, aliases }: CheckContext,
  includedAliases: IncludedAliases,
): [string, Entry][] {
  const [alias, entry] = aliasEntry
  const scopes = includedAliases.filter(scope => scope.name === alias || scope.alias === alias)
  const direct = { id: '', alias }
  if (scopes.length === 0) return [[settingsFor(c, direct, aliases).engine, entry]]

  const users = (steps ?? []).filter(
    step =>
      step.alias === alias ||
      scopes.some(scope => step.alias === scope.alias && step.id.startsWith(scope.prefix)),
  )
  if (users.length === 0) {
    const declarations = scopes.map(scope => ({ id: scope.prefix, alias: scope.alias }))
    if (Object.hasOwn(aliases ?? {}, alias) && scopes.every(scope => scope.alias !== alias))
      declarations.push(direct)
    const engines = new Set(declarations.map(step => settingsFor(c, step, aliases).engine))
    return [...engines].map(engine => [engine, entry])
  }

  return consumedAliasEntries(c, aliasEntry, users, aliases)
}

/** Every entry of the file with the engines it resolves to. */
function entriesOf(
  c: Configuration,
  context: CheckContext,
  includedAliases: IncludedAliases,
): [Path, Entry, string][] {
  const { steps, aliases } = context
  const { defaults } = c
  return [
    [['defaults'], defaults, defaults.engine],
    ...(c.supervisor === undefined
      ? []
      : [
          [['supervisor'], c.supervisor, c.supervisor.engine ?? defaults.engine] as [
            Path,
            Entry,
            string,
          ],
        ]),
    ...Object.entries(c.aliases ?? {}).flatMap(entry =>
      aliasChecks(c, entry, context, includedAliases).map(
        ([engine, consumed]): [Path, Entry, string] => [['aliases', entry[0]], consumed, engine],
      ),
    ),
    ...Object.entries(c.steps ?? {}).map(([id, e]): [Path, Entry, string] => [
      ['steps', id],
      e,
      settingsFor(c, steps?.find(s => s.id === id) ?? { id }, aliases).engine,
    ]),
  ]
}

/** A loop has assignment and max, but does not launch with engine settings. */
function loopOptionErrors(
  c: Configuration,
  steps: NonNullable<CheckContext['steps']>,
  at: Issue,
): WorkflowError[] {
  return Object.entries(c.steps ?? {}).flatMap(([id, entry]) => {
    const step = steps.find(one => one.id === id)
    if (step?.kind === 'loop')
      return (['engine', 'model', 'effort'] as const)
        .filter(key => entry[key] !== undefined)
        .map(key =>
          at(['steps', id, key], `only max can be overridden for loop '${id}'`, `remove '${key}'`),
        )
    return entry.max === undefined
      ? []
      : [at(['steps', id, 'max'], `max is only allowed for a loop id`, 'remove max or name a loop')]
  })
}

function hostSkillErrors(
  c: Configuration,
  steps: NonNullable<CheckContext['steps']>,
  at: Issue,
): WorkflowError[] {
  return steps.flatMap(({ id, kind }) =>
    c.steps?.[id]?.skill !== undefined &&
    (kind === 'loop' || (kind !== undefined && kindOf(kind).host === true))
      ? [at(['steps', id, 'skill'], 'skill is only allowed on an agent step', "remove 'skill'")]
      : [],
  )
}

/** What the workflow adds: an unknown step id warns; an undeclared alias and an engine used and not installed refuse. */
function checkWorkflow(
  c: Configuration,
  { steps, aliases }: CheckContext,
  includedAliases: IncludedAliases,
  { facts, at }: Ctx,
): Found {
  if (steps === undefined) return { errors: [], warnings: [] }

  const ids = new Set(steps.map(s => s.id))
  const loopOptions = loopOptionErrors(c, steps, at)
  const warnings = Object.keys(c.steps ?? {})
    .filter(id => !ids.has(id))
    .map(id =>
      at(
        ['steps', id],
        `no step '${id}' in the running workflow`,
        'remove it, or ignore if another workflow uses it',
      ),
    )
  const includedNames = new Set(includedAliases.map(scope => scope.name))
  const undeclared = Object.keys(c.aliases ?? {})
    .filter(alias => !Object.hasOwn(aliases ?? {}, alias) && !includedNames.has(alias))
    .map(alias =>
      at(
        ['aliases', alias],
        `alias '${alias}' is not one the workflow declares`,
        "remove it, or declare it in the workflow's aliases",
      ),
    )
  const used = new Set(
    steps
      .filter(s => s.kind !== 'loop' && !interactiveOf(s))
      .map(s => settingsFor(c, s, aliases).engine),
  )
  const notInstalled = [...used]
    .filter(engine => facts.known(engine) && !facts.installed(engine))
    .map(engine =>
      at(
        ['defaults', 'engine'],
        `engine '${engine}' is not installed`,
        `install ${engine}, or choose another configuration`,
      ),
    )
  return {
    errors: [...loopOptions, ...hostSkillErrors(c, steps, at), ...undeclared, ...notInstalled],
    warnings,
  }
}

/** The checks of design §5 that need the engines. A file that parsed has the right shape already. */
export function checkAgainstEngines(c: Configuration, context: CheckContext): ConfigurationCheck {
  const { engineFlag, workflow } = context
  const plan =
    workflow === undefined
      ? context
      : { ...context, aliases: workflow.aliases, steps: addressedSteps(workflow) }
  const at: Issue = (path, problem, fix) =>
    errorAt({ file: context.file, lines: context.lines ?? {} }, path, { problem, fix })
  const ctx = { facts: context.facts, at }
  const includedAliases = includedAliasesOf(plan)
  const found = [
    ...entriesOf(c, plan, includedAliases).map(([path, entry, engine]) =>
      checkEntry(path, entry, engine, ctx),
    ),
    checkWorkflow(c, plan, includedAliases, ctx),
  ]
  const flagged =
    engineFlag !== undefined && c.defaults.engine !== engineFlag
      ? [
          at(
            ['defaults', 'engine'],
            `defaults.engine is '${c.defaults.engine}' but --engine is '${engineFlag}'`,
            `pass --engine ${c.defaults.engine}, or choose a ${engineFlag} configuration`,
          ),
        ]
      : []
  return {
    errors: [...found.flatMap(f => f.errors), ...flagged],
    warnings: found.flatMap(f => f.warnings),
  }
}
