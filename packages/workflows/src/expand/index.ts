import {
  errorAt,
  FROZEN_INCLUDED_ALIASES,
  includedAliasKeys,
  untilStep,
  type Step,
  type Workflow,
  type WorkflowError,
} from '../grammar'
import { mapOutputs } from '../grammar/when'
import { parseWorkflow, type ParamBinding } from '../grammar/parse'
import type { ParamSources } from '../params'

export interface WorkflowSource {
  readonly text: string
  readonly file: string
}

/** Freeze the validated expansion in the same format for every host. */
export function expandedWorkflowSource(workflow: Workflow, source: WorkflowSource): WorkflowSource {
  const expanded =
    workflow.params !== undefined ||
    /\$\$\{|\$\{params\./.test(source.text) ||
    workflow.steps.some(
      step =>
        step.id.includes('/') ||
        step.prompt?.file !== undefined ||
        step.steps?.some(child => child.id.includes('/') || child.prompt?.file !== undefined),
    )
  if (!expanded) return source
  const entries = (steps: Workflow['steps']): Record<string, unknown> =>
    Object.fromEntries(
      steps.map(({ id, steps: children, ...step }) => [
        id,
        { ...step, ...(children && { steps: entries(children) }) },
      ]),
    )
  const { version, name, description, aliases, select, assign, telemetryDirectory, steps } =
    workflow
  const text = JSON.stringify(
    {
      version,
      name,
      description,
      aliases,
      select,
      assign,
      telemetryDirectory,
      steps: entries(steps),
    },
    null,
    2,
  )
  const keys = workflow[includedAliasKeys]
  const provenance = keys?.length ? `${FROZEN_INCLUDED_ALIASES}${keys.join(' ')}\n` : ''
  return { ...source, text: `${provenance}${text}\n` }
}
export interface Expansion {
  readonly workflow?: Workflow
  readonly errors: readonly WorkflowError[]
  readonly origins: Readonly<Record<string, { readonly file: string; readonly line: number }>>
  readonly includeClashes: (skillExists: (name: string) => boolean) => WorkflowError[]
}

function recordOrigins(
  origins: Record<string, { file: string; line: number }>,
  workflow: Workflow,
  step: Step,
  id: string,
): void {
  origins[id] = {
    file: workflow.file,
    line: workflow.lines[JSON.stringify(['steps', step.id])] ?? 1,
  }
  for (const [key, line] of Object.entries(workflow.lines)) {
    const path = JSON.parse(key) as string[]
    if (path[0] === 'steps' && path[1] === step.id)
      origins[['steps', id, ...path.slice(2)].join('.')] = { file: workflow.file, line }
  }
}

type ExpansionState = {
  errors: WorkflowError[]
  origins: Record<string, { file: string; line: number }>
  outputSteps: Record<string, string>
  aliases: Record<string, NonNullable<Workflow['aliases']>[string]>
  resolve: (name: string) => WorkflowSource | undefined
  skillExists: ((name: string) => boolean) | undefined
  includes: { name: string; clash: WorkflowError }[]
}

type StepContext = { workflow: Workflow; step: Step; id: string }

/** The first included step, when undeclared, waits for what its caller waits for. */
const inheritedNeeds = (child: Step, caller: Step) =>
  child.needs === undefined && caller.needs !== undefined ? { needs: caller.needs } : {}

function firstChild(child: Step, step: Step, id: string) {
  return {
    ...(step.each === 'cards' && { each: 'cards' as const, 'each-group': id }),
    ...inheritedNeeds(child, step),
  }
}

function forwardOptions(context: StepContext, included: Workflow): Step[] {
  const { step, id } = context
  const assign = step.assign ?? included.assign
  return included.steps.map((child, index) => ({
    ...child,
    ...(index === 0 && { ...firstChild(child, step, id) }),
    ...(index === included.steps.length - 1 &&
      step['on-failed'] && { 'on-failed': step['on-failed'] }),
    ...(child.assign === undefined &&
      assign !== undefined && {
        assign,
        'assign-source':
          step.assign === undefined
            ? (`workflows.${included.name}.assign` as const)
            : (`steps.${id}.assign` as const),
      }),
  }))
}

/**
 * A conditional include decides once: an `entry` step carries the condition and settles `ok` when
 * it is true, `skipped` otherwise; every step of the include belongs to its group and waits for it.
 */
function groupSteps({ step, id }: StepContext, steps: Step[]): Step[] {
  const prefix = id.slice(0, id.length - step.id.length)
  const entry: Step = {
    id,
    kind: 'generic',
    entry: true,
    when: mapOutputs(step.when!, ref => `${prefix}${ref}`),
    ...(step.needs && { needs: step.needs }),
  }
  const members = steps.map(child => ({
    ...child,
    ...(child.group === undefined && {
      group: id,
      ...(child.needs && { needs: [...child.needs, id] }),
    }),
  }))
  return [entry, ...members]
}

function includeSteps(state: ExpansionState, context: StepContext, included: Workflow): Step[] {
  const { workflow, step, id } = context
  const outputId = included.outputs && `${id}/${included.outputs.from}`
  const selected = outputId
    ? included.steps.find(candidate => candidate.id === (state.outputSteps[outputId] ?? outputId))
    : included.steps.at(-1)
  if (!selected) {
    state.errors.push(
      errorAt(workflow, ['steps', step.id], {
        problem: 'include output is missing',
        fix: 'select an existing output step',
      }),
    )
    return []
  }
  state.outputSteps[id] = selected.id
  const steps = forwardOptions(context, included)
  return step.when ? groupSteps(context, steps) : steps
}

function expandLoop(state: ExpansionState, context: StepContext, chain: readonly string[]): Step {
  const { workflow, step, id } = context
  if (!step.steps) return { ...step, id }
  const children = step.steps.flatMap(child => {
    if (!child.uses || !state.resolve(child.uses))
      return [rebaseStep(child, `${id.slice(0, id.length - step.id.length)}${child.id}`)]
    const childState: ExpansionState = { ...state, origins: {} }
    const expanded = expandStep(
      childState,
      { workflow, step: child, id: `${id}/${child.id}` },
      chain,
    )
    for (const result of expanded) {
      const source = `steps.${result.id}`
      const localId = result.id.slice(id.length + 1)
      for (const [key, origin] of Object.entries(childState.origins)) {
        if (key === source || key.startsWith(`${source}.`))
          state.origins[`steps.${id}.steps.${localId}${key.slice(source.length)}`] = origin
      }
    }
    const local = (ref: string) => (ref.startsWith(`${id}/`) ? ref.slice(id.length + 1) : ref)
    return expanded.map(result => ({
      ...result,
      id: local(result.id),
      ...(result.group && { group: local(result.group) }),
    }))
  })
  const target = untilStep(step)
  const until = [...children]
    .reverse()
    .find(child => child.id === target || child.id.startsWith(`${target}/`))
  return {
    ...step,
    id,
    steps: children,
    ...(until && {
      until: typeof step.until === 'object' ? { ...step.until, step: until.id } : until.id,
    }),
  }
}

const prefixedNeeds = (step: Step, prefix: string) =>
  step.needs === undefined ? {} : { needs: step.needs.map(need => `${prefix}${need}`) }

function rebaseStep(step: Step, id: string): Step {
  const prefix = id.slice(0, id.length - step.id.length)
  const route = step['on-resume']
  return {
    ...step,
    ...(prefix && prefixedNeeds(step, prefix)),
    ...(step.when && prefix && { when: mapOutputs(step.when, ref => `${prefix}${ref}`) }),
    ...(route && prefix && { 'on-resume': { ...route, step: `${prefix}${route.step}` } }),
    ...(step.return &&
      prefix && {
        return: {
          ...step.return,
          step: `${prefix}${step.return.step}`,
          ...(step.return.unchanged && { unchanged: `${prefix}${step.return.unchanged}` }),
        },
      }),
  }
}

const INCLUDE_FORBIDDEN_KEYS = [
  'interactive',
  'context',
  'prompt',
  'args',
  'gates',
  'state',
  'on-resume',
  'escalate',
  'timeout-minutes',
  'retries',
] as const

function unsupportedOption(step: Step) {
  const key = INCLUDE_FORBIDDEN_KEYS.find(one => step[one] !== undefined)
  if (key)
    return {
      key,
      problem: `${key} is not supported on an include`,
      fix: `move ${key} into the included workflow`,
    }
  return step.when && step.each
    ? {
        key: 'when',
        problem: 'when is not supported on an include that runs for each card',
        fix: 'put the condition on a step inside the included workflow',
      }
    : undefined
}

function expandStep(state: ExpansionState, context: StepContext, chain: readonly string[]): Step[] {
  const { workflow, step, id } = context
  const target = step.uses === undefined ? undefined : state.resolve(step.uses)
  if (!target) {
    recordOrigins(state.origins, workflow, step, id)
    return [expandLoop(state, { ...context, step: rebaseStep(step, id) }, chain)]
  }
  const unsupported = unsupportedOption(step)
  if (unsupported) {
    state.errors.push(errorAt(workflow, ['steps', step.id, unsupported.key], unsupported))
    return []
  }
  const name = step.uses!
  const clash = errorAt(workflow, ['steps', step.id, 'uses'], {
    problem: `workflow and skill name clash: ${name}`,
    fix: 'rename the workflow or skill',
  })
  if (state.skillExists?.(name)) {
    state.errors.push(clash)
    return []
  }
  state.includes.push({ name, clash })
  if (chain.includes(target.file) || chain.length >= 4) {
    state.errors.push(
      errorAt(workflow, ['steps', step.id, 'uses'], {
        problem: chain.includes(target.file)
          ? `circular include: ${[...chain, target.file].join(' -> ')}`
          : 'include depth exceeds 3',
        fix: 'remove the include cycle or reduce depth',
      }),
    )
    return []
  }
  const included = visit(state, target, {
    prefix: `${id}/`,
    chain: [...chain, target.file],
    binding: includeBinding(workflow, step),
  })
  return included ? includeSteps(state, context, included) : []
}

/** An include's `with` binds the callee's params; a refusal is reported at the caller's `with`. */
function includeBinding(workflow: Workflow, step: Step): ParamBinding {
  return {
    sources: { file: step.with ?? {} },
    where: name => ({
      source: workflow,
      path: ['steps', step.id, 'with', ...(name ? [name] : [])],
    }),
  }
}

const INCLUDED_ALIAS_PREFIX = 'include-'

function encodeIncludedAlias(path: string): string {
  return INCLUDED_ALIAS_PREFIX + Array.from(path, c => c.charCodeAt(0).toString(16)).join('-')
}

/** Read an alias from a frozen workflow, including keys with collision suffixes. */
export function decodeIncludedAlias(key: string): { prefix: string; name: string } | undefined {
  if (!key.startsWith(INCLUDED_ALIAS_PREFIX)) return undefined
  const encoded = key.slice(INCLUDED_ALIAS_PREFIX.length).replace(/(?:-x)+$/, '')
  if (!/^[0-9a-f]{2}(?:-[0-9a-f]{2})*$/.test(encoded)) return undefined
  const path = encoded
    .split('-')
    .map(hex => String.fromCharCode(Number.parseInt(hex, 16)))
    .join('')
  const separator = path.lastIndexOf('/')
  if (separator === -1) return undefined
  return { prefix: path.slice(0, separator + 1), name: path.slice(separator + 1) }
}

function visit(
  state: ExpansionState,
  input: WorkflowSource,
  { prefix, chain, binding }: { prefix: string; chain: readonly string[]; binding?: ParamBinding },
): Workflow | undefined {
  const parsed = parseWorkflow(input.text, input.file, false, binding)
  if (!parsed.workflow) {
    state.errors.push(...parsed.errors)
    return undefined
  }
  const workflow = parsed.workflow
  const names: Record<string, string> = {}
  for (const [name, entry] of Object.entries(workflow.aliases ?? {})) {
    let scoped = prefix ? encodeIncludedAlias(prefix + name) : name
    while (Object.hasOwn(state.aliases, scoped)) scoped += '-x'
    names[name] = scoped
    state.aliases[scoped] = entry
  }
  const scope = (step: Step): Step => ({
    ...step,
    ...(step.alias && { alias: names[step.alias] ?? step.alias }),
    ...(step.steps && { steps: step.steps.map(scope) }),
  })
  return {
    ...workflow,
    steps: workflow.steps
      .map(scope)
      .flatMap(step => expandStep(state, { workflow, step, id: `${prefix}${step.id}` }, chain)),
  }
}

/** The `needs` of an expanded top-level step, with each include name replaced by its steps. */
const bindNeedsOf = (step: Step, steps: readonly Step[]): Step =>
  step.needs === undefined
    ? step
    : {
        ...step,
        needs: step.needs.flatMap(need =>
          need === step.group ? [need] : includedIds(need, steps),
        ),
      }

/** A `needs` naming an include waits for every step the include expanded to. */
function includedIds(need: string, steps: readonly Step[]): string[] {
  if (steps.some(step => step.id === need && !step.entry)) return [need]
  const expanded = steps
    .filter(step => step.id === need || step.id.startsWith(`${need}/`))
    .map(step => step.id)
  return expanded.length > 0 ? expanded : [need]
}

/** Replace includes in source order, retaining the location of each resulting step. */
export function expand(
  source: WorkflowSource,
  resolve: (name: string) => WorkflowSource | undefined,
  skillExists?: (name: string) => boolean,
  params: ParamSources = {},
): Expansion {
  const state: ExpansionState = {
    errors: [],
    origins: {},
    outputSteps: {},
    aliases: {},
    resolve,
    skillExists,
    includes: [],
  }
  const workflow = visit(state, source, {
    prefix: '',
    chain: [source.file],
    binding: { sources: params },
  })
  const bind = (step: Step): Step => {
    const select = (ref: string) => {
      const dot = ref.indexOf('.')
      const selected = state.outputSteps[ref.slice(0, dot)]
      return selected ? `${selected}${ref.slice(dot)}` : ref
    }
    return {
      ...step,
      ...(step.when && { when: mapOutputs(step.when, select) }),
      ...(step.steps && { steps: step.steps.map(bind) }),
    }
  }
  return {
    ...(workflow &&
      state.errors.length === 0 && {
        workflow: {
          ...workflow,
          steps: workflow.steps.map(bind).map(step => bindNeedsOf(step, workflow.steps)),
          aliases: state.aliases,
          [includedAliasKeys]: Object.keys(state.aliases).filter(
            key => !Object.hasOwn(workflow.aliases ?? {}, key),
          ),
        },
      }),
    errors: state.errors,
    origins: state.origins,
    includeClashes: exists =>
      state.includes.filter(({ name }) => exists(name)).map(({ clash }) => clash),
  }
}
