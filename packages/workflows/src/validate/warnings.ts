import {
  addressedSteps,
  errorAt,
  escalationAction,
  untilStep,
  type Step,
  type Workflow,
  type WorkflowError,
} from '../grammar'
import { labelsOf } from '../grammar/when'

/** `on-failed: continue` on the last step: nothing consumes the failure. */
export function warnings(workflow: Workflow): WorkflowError[] {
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

/** A `labels` step that replaces the `risk` prefix: what `classify-risk` publishes. */
export const classifies = (step: Step): boolean =>
  step.kind === 'labels' &&
  Object.keys((step.with?.['replace'] ?? {}) as Record<string, unknown>).some(
    prefix => prefix.toLowerCase() === 'risk',
  )

export function riskWarnings(workflow: Workflow): WorkflowError[] {
  let classified = false
  return addressedSteps(workflow).flatMap(step => {
    const risk = labelsOf(step.when).some(label => label.startsWith('risk:'))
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
export function reviewExit(step: Step): boolean {
  return (
    step.kind === 'loop' &&
    step.steps?.some(child => child.id === untilStep(step) && child.kind === 'review') === true &&
    escalationAction(step.escalate?.exhausted) !== 'continue'
  )
}

export function reviewOrder(workflow: Workflow): readonly Step[] {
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
export function mergeWarnings(workflow: Workflow): WorkflowError[] {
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
