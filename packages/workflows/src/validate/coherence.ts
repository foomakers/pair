import {
  addressedSteps,
  errorAt,
  untilStep,
  type KindName,
  type Step,
  type When,
  type Workflow,
  type WorkflowError,
} from '../grammar'
import { COMMON_FIELDS, fieldsOf, kindOf, stepKind } from '../kinds'
import { declaredType, schemaAt, type JsonSchema, type Path } from '../schema'
import { leaves, operatorOf, shapeProblems, splitRef, whenPath } from '../grammar/when'
import { CHECKS } from './checks'
import { LOOP_ONLY, loopChildErrors, loopOwnErrors } from './loops'
import type { CheckStep, Scope, ValidationDeps } from './types'

type Resolved =
  | { readonly schema: JsonSchema | undefined }
  | { readonly problem: string; readonly fix: string }

/** The schema a `when.output` reference reads; none for the status of a step. */
function resolveOutput(workflow: Workflow, ref: string, earlier: ReadonlySet<string>): Resolved {
  const { id, path } = splitRef(ref)
  const target = addressedSteps(workflow).find(one => one.id === id)
  if (!earlier.has(id) || target === undefined)
    return { problem: "'" + id + "' is not a step before this one", fix: 'name an earlier step' }
  const [name = ''] = path
  if (path.length === 1 && name === 'status') return { schema: undefined }
  if (target.kind === 'loop')
    return { problem: "loop '" + id + "' has no output '" + name + "'", fix: 'use status' }
  const outputs = stepKind(target.kind, target).outputs
  const declared = fieldsOf(outputs)
  if (!declared.includes(name))
    return {
      problem: "step '" + id + "' has no output '" + name + "'",
      fix: 'use one of ' + declared.join(', '),
    }
  const found = schemaAt(outputs, path)
  return 'problem' in found
    ? { problem: "step '" + id + "' " + found.problem, fix: found.fix }
    : { schema: found }
}

const valueType = (value: unknown) =>
  typeof value === 'number'
    ? Number.isInteger(value)
      ? 'integer'
      : 'number'
    : value === null
      ? 'null'
      : typeof value

type Problem = { readonly problem: string; readonly fix: string }

function numberErrors(node: When, schema: JsonSchema | undefined, label: string): Problem[] {
  const type = schema && declaredType(schema)
  if (type === 'integer') return []
  const operator = operatorOf(node)
  return [
    {
      problem:
        label +
        ": '" +
        operator +
        "' needs a number but " +
        node.output +
        ' is ' +
        (schema === undefined ? 'a status' : (type ?? 'untyped')),
      fix: "compare an integer output, or use 'is'",
    },
  ]
}

function valueErrors(node: When, schema: JsonSchema | undefined, label: string): Problem[] {
  const type = schema && declaredType(schema)
  const allowed = schema?.enum
  const miss = (value: unknown): Problem[] =>
    allowed !== undefined
      ? [
          {
            problem: label + ': ' + JSON.stringify(value) + ' is not one of ' + allowed.join(', '),
            fix: 'use one of ' + allowed.join(', '),
          },
        ]
      : [
          {
            problem:
              label + ': ' + JSON.stringify(value) + ' is not ' + type + ' (' + node.output + ')',
            fix: 'write a value of type ' + type,
          },
        ]
  return (Array.isArray(node.is) ? node.is : [node.is]).flatMap(value => {
    const fits =
      allowed !== undefined
        ? allowed.includes(value)
        : type === undefined || valueType(value) === type
    return fits ? [] : miss(value)
  })
}

/** Each operator against the type the output declares. */
function operatorErrors(node: When, schema: JsonSchema | undefined, label: string): Problem[] {
  const operator = operatorOf(node)
  if (operator === 'is') return valueErrors(node, schema, label)
  return operator === undefined || operator === 'exists' ? [] : numberErrors(node, schema, label)
}

/** A `when` is well formed at any depth; each `output` reads the status or a declared output of an earlier step. */
export function whenErrors(
  { workflow }: Scope,
  step: Step,
  path: readonly string[],
  earlier: ReadonlySet<string>,
): WorkflowError[] {
  const { when } = step
  if (when === undefined) return []
  const at = (at: Path, problem: string, fix: string) =>
    errorAt(workflow, [...path, 'when', ...at], { problem, fix })
  const shape = shapeProblems(when)
  if (shape.length > 0)
    return shape.map(one => at(one.path, whenPath(one.path) + ': ' + one.problem, one.fix))
  return leaves(when).flatMap(({ node, path: leaf }) => {
    if (node.output === undefined) return []
    const ref = node.output
    const found = resolveOutput(workflow, ref, earlier)
    const outputAt = [...leaf, 'output']
    if ('problem' in found)
      return [
        at(
          outputAt,
          leaf.length === 0
            ? found.problem
            : whenPath(outputAt) + ' (' + ref + '): ' + found.problem,
          found.fix,
        ),
      ]
    const operator = operatorOf(node) as string
    const label = whenPath([...leaf, operator]) + ' (' + ref + ')'
    return operatorErrors(node, found.schema, label).map(one =>
      at([...leaf, operator], one.problem, one.fix),
    )
  })
}

/** A declared output may not take the name of a field of its kind or a common result field. */
export function collisionErrors(
  workflow: Workflow,
  step: Step & { kind: KindName },
  path: readonly string[],
): WorkflowError[] {
  const own = fieldsOf(kindOf(step.kind).outputs)
  return fieldsOf(step.outputs ?? {}).flatMap(name => {
    const taken = own.includes(name)
      ? `the '${name}' output of kind '${step.kind}'`
      : COMMON_FIELDS.includes(name)
        ? `the common result field '${name}'`
        : undefined
    return taken === undefined
      ? []
      : [
          errorAt(workflow, [...path, 'outputs', name], {
            problem: `output '${name}' collides with ${taken}`,
            fix: `rename the output '${name}'`,
          }),
        ]
  })
}
/** Every declared input resolves through the declared outputs of an earlier step, with the type it expects. */
export function inputErrors(
  { workflow, available }: Scope,
  step: Step,
  path: readonly string[],
  earlier: ReadonlySet<string>,
): WorkflowError[] {
  const full = workflow.lines[JSON.stringify([...path, 'inputs', 'properties'])] !== undefined
  return Object.entries(step.inputs?.properties ?? {}).flatMap(([name, expected]) => {
    const at = (problem: string, fix: string) => [
      errorAt(workflow, [...path, 'inputs', ...(full ? ['properties'] : []), name], {
        problem: `input '${name}': ${problem}`,
        fix,
      }),
    ]
    const [id = '', ...rest] = name.split('.')
    if (rest.length === 0)
      return available.has(name)
        ? []
        : at(
            'neither a launch argument nor an output of an earlier step',
            'bind it to <step>.<field> or a launch argument',
          )
    const target = addressedSteps(workflow).find(one => one.id === id)
    if (!earlier.has(id) || target === undefined)
      return at(`'${id}' is not a step before this one`, 'name an earlier step')
    if (target.kind === 'loop') return at(`loop '${id}' has no outputs`, 'name a step inside it')
    const found = schemaAt(stepKind(target.kind, target).outputs, rest)
    if ('problem' in found) return at(`step '${id}' ${found.problem}`, found.fix)
    const mismatch = typeMismatch(`step '${id}' returns ${rest.join('.')}`, found, expected)
    return mismatch === undefined ? [] : at(mismatch.problem, mismatch.fix)
  })
}

const typeMismatch = (what: string, found: JsonSchema, expected: JsonSchema) => {
  const [has, wants] = [declaredType(found), declaredType(expected)]
  return has === undefined || wants === undefined || has === wants
    ? undefined
    : { problem: `${what} as ${has}, expected ${wants}`, fix: `declare the input as ${has}` }
}

export function plainStepErrors(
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
  const inputs = inputErrors(scope, step, path, earlier)
  fieldsOf(stepKind(step.kind, step).outputs).forEach(output =>
    step.when === undefined ? available.add(output) : available.has(output) || optional.add(output),
  )
  return [
    ...misplaced,
    ...unmet,
    ...inputs,
    ...collisionErrors(workflow, step, path),
    ...whenErrors(scope, step, path, earlier),
    ...CHECKS.flatMap(check => check(workflow, step, deps, path)),
  ]
}
export function eachErrors(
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

export function coherenceErrors(workflow: Workflow, deps: ValidationDeps): WorkflowError[] {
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
    if (step.kind !== 'loop' && fieldsOf(stepKind(step.kind, step).outputs).includes('cards'))
      cardsProduced = true
    return errors
  })
}

export function resumeRouteErrors(workflow: Workflow): WorkflowError[] {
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
