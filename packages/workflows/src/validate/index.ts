import {
  addressedSteps,
  ancestorsOf,
  cardStateOf,
  errorAt,
  escalationAction,
  expandedStepSchema,
  parseWorkflow,
  untilMax,
  untilOnMax,
  untilStep,
  type KindName,
  type Step,
  type Workflow,
  type WorkflowError,
} from '../grammar'
import type { Configuration } from '../configuration/schema'
import { settingsFor } from '../configuration/settings'
import { isSafeProse } from '../dispatch'
import { expand, type WorkflowSource } from '../expand'
import {
  fieldsOf,
  findKind,
  kindByName,
  kindOf,
  projectKindFinder,
  skillForStep,
  useProjectKinds,
  type KindFile,
} from '../kinds'
import { textsOf, violations } from '../schema'
import { contextWarnings, type ResumeFacts } from './context-warnings'
import { escalationWarnings } from './escalation-warnings'

export { resumeEngineWarnings, type ResumeFacts } from './context-warnings'

/** What the validator asks of its caller: the package reads no skill directory and no adoption file itself. */
export interface ValidationDeps {
  readonly resolveWorkflow?: (name: string) => WorkflowSource | undefined
  readonly availableWorkflows?: readonly string[]
  /** Whether a skill of that name is installed. */
  readonly skillExists: (name: string) => boolean
  /** Resolve an implicit kind default for this installation, if it uses a different name. */
  readonly defaultSkillExists?: (name: string) => boolean
  /** Check the definition now and probe step skills after configuration selection. */
  readonly deferSkillProbe?: boolean
  /** The keys of the Custom Gate Registry. */
  readonly gateKeys: readonly string[]
  /** The targets of the Custom Gate Registry. */
  readonly gateTargets?: readonly string[]
  /** The text and path of `.pair/adoption/tech/kinds/<name>.yaml`, when it exists. */
  readonly projectKind?: (name: string) => KindFile | undefined
  /** The names of the files in `.pair/adoption/tech/kinds/`. */
  readonly projectKindNames?: readonly string[]
  /** The inputs the launch provides (`card`). */
  readonly launchInputs: readonly string[]
  /** The host's prompt-safety check: every text of the file that reaches an agent passes it. */
  readonly isSafeText: (value: string) => boolean
  /** Whether the host can write escalation comments on the card, queried only when needed. */
  readonly canCommentOnCard?: boolean | (() => boolean)
  /** Effective engines and their resume capability, when already known by the host. */
  readonly resume?: ResumeFacts
}

export interface Validation {
  /** Present only when there is no error. */
  readonly workflow?: Workflow
  readonly errors: readonly WorkflowError[]
  /** Never refuse a workflow. */
  readonly warnings: readonly WorkflowError[]
  /** Uses the original source locations of expanded steps. */
  readonly checkSkills?: (context: WorkflowSkillContext) => WorkflowError[]
}

type Check = (
  workflow: Workflow,
  step: Step,
  deps: ValidationDeps,
  path: readonly string[],
) => WorkflowError[]

const unknownUses: Check = (workflow, step, deps, path) => {
  const name = step.uses ?? ''
  const skill = deps.skillExists(name)
  return [
    errorAt(workflow, [...path, 'uses'], {
      problem: skill ? `'uses' does not name a skill: '${name}'` : `unknown workflow '${name}'`,
      fix: skill
        ? `write skill: ${name}`
        : deps.availableWorkflows?.length
          ? `use one of ${deps.availableWorkflows.join(', ')}`
          : 'add the named workflow',
    }),
  ]
}

const skillErrors: Check = (workflow, step, deps, path) => {
  if (step.uses !== undefined) return unknownUses(workflow, step, deps, path)
  if (step.kind === 'loop' || kindOf(step.kind).host === true) return []
  const skill = step.skill ?? kindOf(step.kind).defaultSkill
  if (skill === undefined)
    return [
      errorAt(workflow, path, {
        problem: `a ${step.kind} step has no default skill`,
        fix: "add 'skill' with the skill to run",
      }),
    ]
  if (deps.deferSkillProbe) return []
  const exists =
    step.skill === undefined ? (deps.defaultSkillExists ?? deps.skillExists) : deps.skillExists
  return skillAvailabilityErrors(workflow, path, skill, {
    exists,
    isSafeText: deps.isSafeText,
    implicit: step.skill === undefined,
  })
}

function skillAvailabilityErrors(
  workflow: Workflow,
  path: readonly string[],
  skill: string,
  {
    engine,
    exists,
    implicit,
    isSafeText,
  }: {
    engine?: string
    exists: (skill: string) => boolean
    implicit: boolean
    isSafeText: (value: string) => boolean
  },
): WorkflowError[] {
  if (!isSafeText(skill))
    return [
      errorAt(workflow, [...path, 'skill'], {
        problem: 'skill name is not safe to hand to an agent',
        fix: 'use a short, plain skill name',
      }),
    ]
  if (exists(skill)) return []
  return [
    errorAt(workflow, [...path, 'skill'], {
      problem: `skill '${skill}' is not installed${engine === undefined ? '' : ` for engine '${engine}'`}`,
      fix: implicit
        ? 'declare the installed skills target in pair.config.json, or run pair-cli update with the install configuration'
        : "install it, or name an installed skill in 'skill'",
    }),
  ]
}

export interface WorkflowSkillContext {
  readonly configuration?: Configuration | undefined
  readonly engine: string
  readonly skillExists: (name: string, engine: string) => boolean
  readonly defaultSkill: (name: string) => string | undefined
  readonly isSafeText: (value: string) => boolean
}

/** Check the names agents will invoke after the run's configuration has been selected. */
export function checkWorkflowSkills(
  workflow: Workflow,
  { configuration, engine, skillExists, defaultSkill, isSafeText }: WorkflowSkillContext,
): WorkflowError[] {
  const check = (step: Step, path: readonly string[], id: string): WorkflowError[] => {
    if (step.kind === 'loop' || kindOf(step.kind).host === true) return []
    const { engine: stepEngine, skill: override } = configuration
      ? settingsFor(configuration, { ...step, id }, workflow.aliases)
      : { engine, skill: undefined }
    const implicit = override === undefined && step.skill === undefined
    const kindDefault = kindOf(step.kind).defaultSkill
    const installed = implicit && kindDefault !== undefined ? defaultSkill(kindDefault) : undefined
    const skill = skillForStep(step, () => installed, override)
    return skill === undefined
      ? []
      : skillAvailabilityErrors(workflow, path, skill, {
          engine: stepEngine,
          implicit,
          isSafeText,
          exists: name => installed !== undefined || skillExists(name, stepEngine),
        })
  }
  return workflow.steps.flatMap(step => [
    ...check(step, ['steps', step.id], step.id),
    ...(step.steps ?? []).flatMap(child =>
      check(child, ['steps', step.id, 'steps', child.id], `${step.id}/${child.id}`),
    ),
  ])
}

const withErrors: Check = (workflow, step, _deps, path) => {
  const disallowedClassify =
    step.kind !== 'review' && step.kind !== 'refine-story' && step.with?.['classify'] !== undefined
  const found = step.kind === 'loop' ? [] : violations(kindOf(step.kind).with, step.with ?? {})
  const errors = found
    .filter(one => !(disallowedClassify && one.path.length === 1 && one.path[0] === 'classify'))
    .map(one => errorAt(workflow, [...path, 'with', ...one.path], one))
  if (disallowedClassify)
    errors.push(
      errorAt(workflow, [...path, 'with', 'classify'], {
        problem: "'classify' is only allowed on review and refine-story steps",
        fix: 'remove it or use a review or refine-story step',
      }),
    )
  return errors
}

const reservedOutputs: Check = (workflow, step, _deps, path) =>
  step.kind !== 'loop' && fieldsOf(kindOf(step.kind).outputs).includes('status')
    ? [
        errorAt(workflow, path, {
          problem: `kind '${step.kind}' declares the reserved output 'status'`,
          fix: 'rename the kind output',
        }),
      ]
    : []

const gateErrors: Check = (workflow, step, deps, path) => {
  if (step.kind === 'loop') return []
  const own = step.gates
  const inWith = step.with?.['gates']
  const [gates, at] =
    own !== undefined
      ? [own, [...path, 'gates']]
      : kindOf(step.kind).with.properties?.['gates'] !== undefined && Array.isArray(inWith)
        ? [inWith, [...path, 'with', 'gates']]
        : [undefined, path]
  if (gates === undefined) return []
  const known = deps.gateKeys
  const ok = (entry: string) =>
    (entry.startsWith('command:') && entry.length > 8) ||
    (entry.startsWith('target:') && (deps.gateTargets ?? []).includes(entry.slice(7)))
  return gates.flatMap((key: unknown, index) =>
    typeof key !== 'string' || known.includes(key) || ok(key)
      ? []
      : [
          errorAt(workflow, [...at, index], {
            problem: key.startsWith('target:')
              ? `unknown gate target '${key.slice(7)}'`
              : key === 'command:'
                ? 'an empty gate command'
                : `unknown gate key '${key}'`,
            fix:
              known.length > 0
                ? `use one of ${known.join(', ')}`
                : "give each gate a 'Key' in the Custom Gate Registry of way-of-working.md",
          }),
        ],
  )
}

const safetyErrors: Check = (workflow, step, deps, path) =>
  [...textsOf(step.with ?? {}, [...path, 'with']), ...textsOf(step.args ?? {}, [...path, 'args'])]
    .filter(([, text]) => !deps.isSafeText(text))
    .map(([path, text]) =>
      errorAt(workflow, path, {
        problem: `${JSON.stringify(text)} is not safe to hand to an agent`,
        fix: 'write short plain text: no backtick, no $(, no line break',
      }),
    )

/** A `gate` runs something: `gates`, `checks` or both. */
const gateNeedsWork: Check = (workflow, step, _deps, path) =>
  step.kind === 'gate' &&
  step.gates === undefined &&
  step.with?.['gates'] === undefined &&
  step.with?.['checks'] === undefined
    ? [
        errorAt(workflow, path, {
          problem: 'a gate has neither gates nor checks',
          fix: "add 'with.gates' (registry keys) or 'with.checks'",
        }),
      ]
    : []

const failedEscalationErrors: Check = (workflow, step, _deps, path) => {
  const rule = escalationAction(step.escalate?.failed)
  const shorthand = step['on-failed']
  return rule !== undefined && shorthand !== undefined && rule !== shorthand
    ? [
        errorAt(workflow, [...path, 'escalate', 'failed'], {
          problem: 'escalate.failed conflicts with on-failed',
          fix: 'remove on-failed or make both actions agree',
        }),
      ]
    : []
}

const AGENT_ONLY = ['timeout-minutes', 'retries', 'context', 'prompt', 'prompt-at', 'args'] as const

const hostOptionErrors: Check = (workflow, step, _deps, path) =>
  step.kind !== 'loop' && kindOf(step.kind).host === true
    ? AGENT_ONLY.filter(key => step[key] !== undefined).map(key =>
        errorAt(workflow, [...path, key], {
          problem: `${key} is only allowed on an agent step`,
          fix: `remove '${key}'`,
        }),
      )
    : []

const promptErrors: Check = (workflow, step, deps, path) => {
  if (step.kind === 'loop' || kindOf(step.kind).host === true) return []
  if (step.prompt === undefined)
    return step['prompt-at'] === undefined
      ? []
      : [
          errorAt(workflow, [...path, 'prompt-at'], {
            problem: 'prompt-at requires a prompt',
            fix: 'add a prompt or remove prompt-at',
          }),
        ]
  return isSafeProse(step.prompt, deps.isSafeText)
    ? []
    : [
        errorAt(workflow, [...path, 'prompt'], {
          problem: 'prompt text is not safe to hand to an agent',
          fix: 'write plain text without backticks, $( or control characters',
        }),
      ]
}

const CHECKS: readonly Check[] = [
  (workflow, step, _deps, path) =>
    step.kind === 'brainstorm' && step.interactive === false
      ? [
          errorAt(workflow, [...path, 'interactive'], {
            problem: 'brainstorm requires an interactive session',
            fix: 'remove interactive: false or set it to true',
          }),
        ]
      : [],
  skillErrors,
  withErrors,
  reservedOutputs,
  gateErrors,
  gateNeedsWork,
  hostOptionErrors,
  promptErrors,
  safetyErrors,
  failedEscalationErrors,
]

const LOOP_REQUIRED = ['until', 'max', 'steps'] as const
const LOOP_ONLY = [...LOOP_REQUIRED, 'on-max'] as const

function loopEscalationErrors(workflow: Workflow, step: Step, path: readonly string[]) {
  const errors = Object.keys(step.escalate ?? {})
    .filter(status => status !== 'exhausted')
    .map(status =>
      errorAt(workflow, [...path, 'escalate', status], {
        problem: 'a loop can only escalate on exhausted',
        fix: `move the ${status} rule to a child step`,
      }),
    )
  const action = escalationAction(step.escalate?.exhausted)
  const shorthand = untilOnMax(step)
  if (action === undefined && shorthand === undefined)
    errors.push(
      errorAt(workflow, path, {
        problem: "missing key 'on-max'",
        fix: "add 'on-max' or 'escalate.exhausted'",
      }),
    )
  if (
    action !== undefined &&
    shorthand !== undefined &&
    (shorthand === 'fail' || action !== 'stop')
  )
    errors.push(
      errorAt(workflow, [...path, 'escalate', 'exhausted'], {
        problem: `escalate.exhausted conflicts with on-max: ${shorthand}`,
        fix: 'keep only on-max or escalate.exhausted',
      }),
    )
  return errors
}

function untilErrors(workflow: Workflow, step: Step, path: readonly string[]): WorkflowError[] {
  const errors: WorkflowError[] = []
  const target = untilStep(step)
  if (typeof step.until === 'object' && step.until.condition.length === 0)
    errors.push(
      errorAt(workflow, [...path, 'until', 'condition'], {
        problem: 'at least one condition is required',
        fix: 'add a when or prompt clause',
      }),
    )
  if (typeof step.until === 'object' && (step.max !== undefined || step['on-max'] !== undefined))
    errors.push(
      errorAt(workflow, path, {
        problem: 'loop limits are declared both beside and inside until',
        fix: 'keep max and on-max inside until',
      }),
    )
  if (target !== undefined && !step.steps?.some(child => child.id === target))
    errors.push(
      errorAt(workflow, [...path, 'until'], {
        problem: `unknown until step '${untilStep(step)}'`,
        fix: 'name a step of this loop',
      }),
    )
  return errors
}

function loopOwnErrors(workflow: Workflow, step: Step, path: readonly string[]): WorkflowError[] {
  const errors = loopEscalationErrors(workflow, step, path)
  for (const key of LOOP_REQUIRED)
    if ((key === 'max' ? untilMax(step) : step[key]) === undefined)
      errors.push(errorAt(workflow, path, { problem: `missing key '${key}'`, fix: `add '${key}'` }))
  errors.push(...untilErrors(workflow, step, path))
  if (step['on-failed'] !== undefined)
    errors.push(
      errorAt(workflow, [...path, 'on-failed'], {
        problem: 'on-failed is not allowed on a loop',
        fix: 'remove it',
      }),
    )
  for (const key of [
    'skill',
    'uses',
    'with',
    'gates',
    'on-resume',
    'return',
    ...AGENT_ONLY,
  ] as const)
    if (step[key] !== undefined)
      errors.push(
        errorAt(workflow, [...path, key], {
          problem: `${key} is not allowed on a loop`,
          fix: `remove '${key}'`,
        }),
      )
  return errors
}

type CheckStep = (step: Step, path: readonly string[]) => WorkflowError[]

function loopChildErrors(
  workflow: Workflow,
  child: Step,
  childPath: readonly string[],
  checkStep: CheckStep,
): WorkflowError[] {
  const raw = Object.fromEntries(Object.entries(child).filter(([key]) => key !== 'id'))
  const errors = violations(expandedStepSchema, raw).map(found =>
    errorAt(workflow, [...childPath, ...found.path], found),
  )
  if (child.kind === 'loop')
    return [
      ...errors,
      errorAt(workflow, childPath, {
        problem: 'nested loop is not allowed',
        fix: 'move this loop outside the parent loop',
      }),
    ]
  if (child['on-failed'] !== undefined)
    errors.push(
      errorAt(workflow, [...childPath, 'on-failed'], {
        problem: 'on-failed is not allowed inside a loop',
        fix: 'remove it',
      }),
    )
  if (child['on-resume'] !== undefined)
    errors.push(
      errorAt(workflow, [...childPath, 'on-resume'], {
        problem: 'on-resume is not allowed inside a loop',
        fix: 'declare the route on a top-level step',
      }),
    )
  if (child.return !== undefined)
    errors.push(
      errorAt(workflow, [...childPath, 'return'], {
        problem: 'return is not allowed inside a loop',
        fix: 'declare the route on a top-level step',
      }),
    )
  return [...errors, ...checkStep(child, childPath)]
}

interface Scope {
  readonly workflow: Workflow
  readonly deps: ValidationDeps
  readonly available: Set<string>
  /** Outputs only a step with `when` produces: it may be skipped, so no later step may need them. */
  readonly optional: Set<string>
}

function outputErrors(
  workflow: Workflow,
  output: string,
  path: readonly string[],
  earlier: ReadonlySet<string>,
): WorkflowError[] {
  const [id = '', name = ''] = output.split('.')
  const target = addressedSteps(workflow).find(one => one.id === id)
  const at = (problem: string, fix: string) => [
    errorAt(workflow, [...path, 'when', 'output'], { problem, fix }),
  ]
  if (!earlier.has(id) || target === undefined)
    return at(`'${id}' is not a step before this one`, 'name an earlier step')
  if (name === 'status') return []
  if (target.kind === 'loop') return at(`loop '${id}' has no output '${name}'`, 'use status')
  const declared = fieldsOf(kindOf(target.kind).outputs)
  return declared.includes(name)
    ? []
    : at(`step '${id}' has no output '${name}'`, `use one of ${declared.join(', ')}`)
}

/** `when.output` reads the status or a declared output of an earlier step (`id` or `loop/id`). */
function whenErrors(
  { workflow }: Scope,
  step: Step,
  path: readonly string[],
  earlier: ReadonlySet<string>,
): WorkflowError[] {
  const { when } = step
  if (when === undefined) return []
  const at = (key: string, problem: string, fix: string) =>
    errorAt(workflow, [...path, 'when', key], { problem, fix })
  const errors: WorkflowError[] = []
  if ((when.output === undefined) !== (when.is === undefined))
    errors.push(
      at(
        when.output === undefined ? 'is' : 'output',
        "'output' and 'is' go together",
        "write both 'output' and 'is'",
      ),
    )
  if (when.output !== undefined) errors.push(...outputErrors(workflow, when.output, path, earlier))
  return errors
}

function plainStepErrors(
  scope: Scope,
  step: Step & { kind: KindName },
  path: readonly string[],
  earlier: ReadonlySet<string>,
): WorkflowError[] {
  const { workflow, deps, available, optional } = scope
  const kind = kindOf(step.kind)
  const misplaced = LOOP_ONLY.filter(key => step[key] !== undefined).map(key =>
    errorAt(workflow, [...path, key], {
      problem: `${key} is only allowed on a loop`,
      fix: `remove '${key}'`,
    }),
  )
  const unmet = (kind.inputs.required ?? [])
    .filter(input => !available.has(input))
    .map(input =>
      errorAt(workflow, path, {
        problem: optional.has(input)
          ? `input '${input}' is only produced by a step with 'when', which may be skipped`
          : `input '${input}' is neither a launch argument nor an output of an earlier step`,
        fix: optional.has(input)
          ? `remove 'when' from the step that returns '${input}'`
          : `put a step that returns '${input}' before it`,
      }),
    )
  fieldsOf(kind.outputs).forEach(output =>
    step.when === undefined ? available.add(output) : available.has(output) || optional.add(output),
  )
  return [
    ...misplaced,
    ...unmet,
    ...whenErrors(scope, step, path, earlier),
    ...CHECKS.flatMap(check => check(workflow, step, deps, path)),
  ]
}

function eachErrors(
  workflow: Workflow,
  step: Step,
  path: readonly string[],
  cardsProduced: boolean,
): WorkflowError[] {
  const errors: WorkflowError[] = []
  if (step.each !== undefined && (step.kind === 'loop' || !cardsProduced))
    errors.push(
      errorAt(workflow, [...path, 'each'], {
        problem:
          step.kind === 'loop'
            ? 'each is not allowed on a loop'
            : 'cards requires an earlier producer',
        fix:
          step.kind === 'loop'
            ? 'remove each from the loop'
            : 'put a step that produces cards earlier',
      }),
    )
  for (const child of step.steps ?? [])
    if (child.each !== undefined)
      errors.push(
        errorAt(workflow, [...path, 'steps', child.id, 'each'], {
          problem: 'each is not allowed inside a loop',
          fix: 'move the step outside the loop',
        }),
      )
  return errors
}

function coherenceErrors(workflow: Workflow, deps: ValidationDeps): WorkflowError[] {
  const available = new Set(deps.launchInputs)
  const scope = { workflow, deps, available, optional: new Set<string>() }
  const seen = new Set<string>()
  const checkStep: CheckStep = (step, path) => {
    const id = path.filter((_, index) => index % 2 === 1).join('/')
    const earlier = new Set(seen)
    if (step.kind !== 'loop') {
      seen.add(id)
      return plainStepErrors(scope, step as Step & { kind: KindName }, path, earlier)
    }
    let exitInputs = new Set(available)
    const errors = [
      ...loopOwnErrors(workflow, step, path),
      ...(step.when === undefined
        ? []
        : [
            errorAt(workflow, [...path, 'when'], {
              problem: 'when is not allowed on a loop',
              fix: 'put when on a step inside it',
            }),
          ]),
      ...(step.steps ?? [])
        .filter(child => child.id === untilStep(step) && child.when !== undefined)
        .map(child =>
          errorAt(workflow, [...path, 'steps', child.id, 'when'], {
            problem: `when is not allowed on the until step '${child.id}'`,
            fix: 'remove it: the loop needs the until step to run',
          }),
        ),
      ...(step.steps ?? []).flatMap(child => {
        const found = loopChildErrors(workflow, child, [...path, 'steps', child.id], checkStep)
        if (child.id === untilStep(step)) exitInputs = new Set(available)
        return found
      }),
    ]
    seen.add(id)
    available.clear()
    exitInputs.forEach(input => available.add(input))
    return errors
  }
  let cardsProduced = false
  return workflow.steps.flatMap(step => {
    const path = ['steps', step.id]
    const errors = [...eachErrors(workflow, step, path, cardsProduced), ...checkStep(step, path)]
    if (step.kind !== 'loop' && fieldsOf(kindOf(step.kind).outputs).includes('cards'))
      cardsProduced = true
    return errors
  })
}

function resumeRouteErrors(workflow: Workflow): WorkflowError[] {
  return workflow.steps.flatMap((step, index) => {
    const unchanged = step.return?.unchanged
    const target = workflow.steps.findIndex(one => one.id === unchanged)
    const start = workflow.steps.findIndex(one => one.id === step.return?.step)
    const unchangedErrors =
      unchanged !== undefined && (target < start || target >= index)
        ? [
            errorAt(workflow, ['steps', step.id, 'return', 'unchanged'], {
              problem: `'${unchanged}' is not between the return target and this step`,
              fix: 'name a step between the return target and this step',
            }),
          ]
        : []
    return [
      ...unchangedErrors,
      ...(['on-resume', 'return'] as const).flatMap(key => {
        const route = step[key]
        if (
          route === undefined ||
          workflow.steps.slice(0, index).some(one => one.id === route.step)
        )
          return []
        return [
          errorAt(workflow, ['steps', step.id, key, 'step'], {
            problem: `'${route.step}' is not an earlier top-level step`,
            fix: 'name an earlier step or loop',
          }),
        ]
      }),
    ]
  })
}

/** `on-failed: continue` on the last step: nothing consumes the failure. */
function warnings(workflow: Workflow): WorkflowError[] {
  const last = workflow.steps[workflow.steps.length - 1]
  return last?.['on-failed'] === 'continue'
    ? [
        errorAt(workflow, ['steps', last.id, 'on-failed'], {
          problem: 'on-failed: continue on the last step; no step consumes the failure',
          fix: 'remove it, or put a step after it',
        }),
      ]
    : []
}

const classifies = (step: Step): boolean =>
  step.kind === 'classify' ||
  ((step.kind === 'review' || step.kind === 'refine-story') && step.with?.['classify'] !== false)

function riskWarnings(workflow: Workflow): WorkflowError[] {
  let classified = false
  return addressedSteps(workflow).flatMap(step => {
    const risk = [...(step.when?.has ?? []), ...(step.when?.lacks ?? [])].some(label =>
      label.startsWith('risk:'),
    )
    const path = step.id.split('/').flatMap(id => ['steps', id])
    const found =
      risk && !classified
        ? [
            errorAt(workflow, [...path, 'when'], {
              problem: 'risk condition has no earlier classification step',
              fix: 'add a classify step before this condition',
            }),
          ]
        : []
    if (classifies(step)) classified = true
    return found
  })
}

/** A successful review loop exits at the review, before running any later fix. */
function reviewExit(step: Step): boolean {
  return (
    step.kind === 'loop' &&
    step.steps?.some(child => child.id === untilStep(step) && child.kind === 'review') === true &&
    escalationAction(step.escalate?.exhausted) !== 'continue'
  )
}

function reviewOrder(workflow: Workflow): readonly Step[] {
  const reviews = new Set(
    workflow.steps.filter(reviewExit).map(step => `${step.id}/${untilStep(step)}`),
  )
  const flat = addressedSteps(workflow)
  return workflow.steps.flatMap(step => {
    if (step.kind !== 'loop') return [step]
    const children = flat.filter(child => child.id.startsWith(`${step.id}/`))
    return [
      ...children.filter(child => !reviews.has(child.id)),
      ...children.filter(child => reviews.has(child.id)),
    ]
  })
}

/** `merge` with no approval, review or head check before it: the engine blocks nothing, so say it. */
function mergeWarnings(workflow: Workflow): WorkflowError[] {
  const flat = reviewOrder(workflow)
  return flat.flatMap((step, index) => {
    if (step.kind !== 'merge') return []
    const before = flat.slice(0, index)
    const approval = before.some(one => one.kind === 'approval')
    const path = ['steps', step.id.split('/')[0] ?? step.id]
    const lastChange = before.reduce(
      (at, one, i) => (one.kind === 'implement' || one.kind === 'fix' ? i : at),
      -1,
    )
    const missing = [
      approval ? '' : 'approval step',
      lastChange >= 0 && !before.slice(lastChange).some(one => one.kind === 'review')
        ? 'review after the last code-changing step'
        : '',
      before.some(
        one =>
          one.kind === 'gate' &&
          (one.with?.['checks'] as string[] | undefined)?.includes('head-unchanged'),
      )
        ? ''
        : "gate with the 'head-unchanged' check",
    ].filter(Boolean)
    const guards = missing.map(what =>
      errorAt(workflow, path, {
        problem: `merge has no ${what}`,
        fix: `add a ${what} before the merge, or accept that it merges without`,
      }),
    )
    if (approval) return guards
    return [
      ...guards,
      ...before.flatMap(producer =>
        (['blocked', 'needs-decision'] as const)
          .filter(status => escalationAction(producer.escalate?.[status]) === 'continue')
          .map(status =>
            errorAt(workflow, path, {
              problem: `merge can follow '${status}' on '${producer.id}' without approval`,
              fix: `add an approval step before merge or set escalate.${status} to stop`,
            }),
          ),
      ),
    ]
  })
}

/** A cited shipped/loop kind whose name a project kind file also takes: the file would be silently ignored. */
function shadowedKindError(
  workflow: Workflow,
  step: { id: string; kind: string },
  deps: ValidationDeps,
): WorkflowError | undefined {
  if (!(step.kind === 'loop' || Object.hasOwn(kindByName, step.kind))) return undefined
  if (!deps.projectKindNames?.includes(step.kind)) return undefined
  return errorAt(workflow, [...step.id.split('/').flatMap(id => ['steps', id]), 'kind'], {
    problem: `'${step.kind}' is the name of a shipped kind or of loop, and kinds/${step.kind}.yaml cannot redefine it`,
    fix: `rename or remove kinds/${step.kind}.yaml`,
  })
}

/** Steps citing a kind no shipped list or project file provides, or a project kind file that is refused. */
function kindErrors(
  workflow: Workflow,
  deps: ValidationDeps,
  refused: ReadonlyMap<string, readonly WorkflowError[]>,
): WorkflowError[] {
  const reported = new Set<string>()
  return addressedSteps(workflow).flatMap(step => {
    const shadowed = shadowedKindError(workflow, step, deps)
    if (shadowed) return [shadowed]
    if (step.kind === 'loop' || findKind(step.kind) !== undefined) return []
    const reasons = refused.get(step.kind)
    if (reasons) {
      if (reported.has(step.kind)) return []
      reported.add(step.kind)
      return [...reasons]
    }
    const path = step.id.split('/').flatMap(id => ['steps', id])
    const project = deps.projectKindNames ?? []
    return [
      errorAt(workflow, [...path, 'kind'], {
        problem: `unknown kind '${step.kind}'`,
        fix: `use a shipped kind (${Object.keys(kindByName).join(', ')}) or a project kind (${project.length > 0 ? project.join(', ') : 'none: add .pair/adoption/tech/kinds/<name>.yaml'})`,
      }),
    ]
  })
}

function supervisorErrors(workflow: Workflow, deps: ValidationDeps): WorkflowError[] {
  const supervisor = workflow.supervisor
  return supervisor && deps.resolveWorkflow && !deps.resolveWorkflow(supervisor.uses)
    ? [
        errorAt(workflow, ['supervisor', 'uses'], {
          problem: `unknown workflow '${supervisor.uses}'`,
          fix: 'add the named workflow',
        }),
      ]
    : []
}

<<<<<<< HEAD
/** A step that changes the worktree: anything but a read-only review or approval, or a step with gates. */
const writesWorktree = (step: Step): boolean =>
  (step.kind !== 'review' && step.kind !== 'approval') || step.gates !== undefined

/** `needs` names earlier top-level steps, once each, and never inside a loop. */
function needsRefErrors(workflow: Workflow): WorkflowError[] {
  const { steps } = workflow
  return steps.flatMap((step, index) => {
    const path = ['steps', step.id]
    const earlier = steps.slice(0, index).map(one => one.id)
    const refs = (step.needs ?? []).filter(id => !earlier.includes(id))
    const unknown = refs.map(id =>
      errorAt(workflow, [...path, 'needs'], {
        problem: `'${id}' is not a step before this one`,
        fix: 'name only earlier steps in needs',
      }),
    )
    const repeated =
      step.needs !== undefined && new Set(step.needs).size !== step.needs.length
        ? [
            errorAt(workflow, [...path, 'needs'], {
              problem: 'needs names a step twice',
              fix: 'list each step once',
            }),
          ]
        : []
    const inLoop = (step.steps ?? [])
      .filter(child => child.needs !== undefined)
      .map(child =>
        errorAt(workflow, [...path, 'steps', child.id, 'needs'], {
          problem: 'needs is not allowed inside a loop',
          fix: 'remove needs from the loop step',
        }),
      )
    return [...unknown, ...repeated, ...inLoop, ...unneededOutput(workflow, step, index)]
  })
}

/** A `when.output` naming an earlier step the step does not need. */
function unneededOutput(workflow: Workflow, step: Step, index: number): WorkflowError[] {
  const output = step.when?.output?.split('.')[0]?.split('/')[0]
  const earlier = workflow.steps.slice(0, index).map(one => one.id)
  if (output === undefined || !earlier.includes(output)) return []
  if (ancestorsOf(step, workflow.steps).has(output)) return []
  return [
    errorAt(workflow, ['steps', step.id, 'when', 'output'], {
      problem: `'${output}' is not needed by this step`,
      fix: 'add it to needs',
    }),
  ]
}

/** Steps that can run at once (neither needs the other) may not both write the worktree or set different board states. */
function concurrentErrors(workflow: Workflow): WorkflowError[] {
  const { steps } = workflow
  return steps.flatMap((later, index) =>
    steps.slice(0, index).flatMap(earlierStep => {
      if (ancestorsOf(later, steps).has(earlierStep.id)) return []
      const pair = `steps '${earlierStep.id}' and '${later.id}'`
      const at = (problem: string, fix: string) =>
        errorAt(workflow, ['steps', later.id], { problem, fix })
      const [a, b] = [cardStateOf(earlierStep)?.state, cardStateOf(later)?.state]
      return [
        ...(writesWorktree(earlierStep) || writesWorktree(later)
          ? [
              at(
                `${pair} can run at once and one writes the worktree`,
                'make one wait for the other with needs',
              ),
            ]
          : []),
        ...(a !== undefined && b !== undefined && a !== b
          ? [
              at(
                `${pair} can run at once and set different board state`,
                'make one wait for the other with needs, or set the same state',
              ),
            ]
          : []),
      ]
    }),
  )
}

function needsErrors(workflow: Workflow): WorkflowError[] {
  return [...needsRefErrors(workflow), ...concurrentErrors(workflow)]
=======
/** Attaches the include origin of the nearest keyed ancestor to an error. */
function originLocator(parsed: object) {
  return (error: WorkflowError): WorkflowError => {
    if (!('origins' in parsed)) return error
    const origins = parsed.origins as Record<string, Partial<WorkflowError>>
    const path = error.key.split('.')
    while (path.length > 0) {
      const origin = origins[path.join('.')]
      if (origin) return { ...error, ...origin }
      path.pop()
    }
    return error
  }
>>>>>>> 52a05e0 ([#717] refactor: extract originLocator (lint max-lines after format, RV787-F4))
}

/**
 * The one validator: form (the grammar) then coherence (skills, inputs, options, gate keys).
 * `pair run <workflow>` calls it before any launch, and `--dry-run` calls nothing else.
 */
export function validate(text: string, file: string, deps: ValidationDeps): Validation {
  const kinds = projectKindFinder(deps.projectKind ?? (() => undefined), deps.isSafeText)
  useProjectKinds(kinds.find)
  const parsed = deps.resolveWorkflow
    ? expand(
        { text, file },
        deps.resolveWorkflow,
        deps.deferSkillProbe ? undefined : deps.skillExists,
      )
    : parseWorkflow(text, file)
  if (parsed.workflow === undefined) return { errors: parsed.errors, warnings: [] }
  const workflow = parsed.workflow
  const locate = originLocator(parsed)
  const unknown = kindErrors(parsed.workflow, deps, kinds.errors())
  const errors =
    unknown.length > 0
      ? unknown.map(locate)
      : [
          ...coherenceErrors(parsed.workflow, deps),
          ...resumeRouteErrors(parsed.workflow),
          ...supervisorErrors(parsed.workflow, deps),
           ...needsErrors(parsed.workflow),
        ].map(locate)
  return errors.length > 0
    ? { errors, warnings: [] }
    : {
        workflow: parsed.workflow,
        errors: [],
        ...(deps.deferSkillProbe && {
          checkSkills: (context: WorkflowSkillContext) => [
            ...('includeClashes' in parsed
              ? parsed.includeClashes(name => context.skillExists(name, context.engine))
              : []),
            ...checkWorkflowSkills(workflow, context).map(locate),
          ],
        }),
        warnings: [
          ...warnings(parsed.workflow),
          ...riskWarnings(parsed.workflow),
          ...escalationWarnings(parsed.workflow, deps.canCommentOnCard),
          ...mergeWarnings(parsed.workflow),
          ...contextWarnings(parsed.workflow, deps.resume),
        ].map(locate),
      }
}
