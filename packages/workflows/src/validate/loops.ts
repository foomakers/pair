import {
  errorAt,
  escalationAction,
  expandedStepSchema,
  untilMax,
  untilOnMax,
  untilStep,
  type Step,
  type Workflow,
  type WorkflowError,
} from '../grammar'
import { violations } from '../schema'
import { AGENT_ONLY } from './checks'
import type { CheckStep } from './types'

export const LOOP_REQUIRED = ['until', 'max', 'steps'] as const
export const LOOP_ONLY = [...LOOP_REQUIRED, 'on-max'] as const

export function loopEscalationErrors(workflow: Workflow, step: Step, path: readonly string[]) {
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

export function untilErrors(
  workflow: Workflow,
  step: Step,
  path: readonly string[],
): WorkflowError[] {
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

export function loopOwnErrors(
  workflow: Workflow,
  step: Step,
  path: readonly string[],
): WorkflowError[] {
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
    'inputs',
    'outputs',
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

export function loopChildErrors(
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
