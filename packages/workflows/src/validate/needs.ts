import {
  ancestorsOf,
  cardStateOf,
  errorAt,
  type Step,
  type Workflow,
  type WorkflowError,
} from '../grammar'
import { leaves } from '../grammar/when'

/** A step that changes the worktree: anything but a read-only review or approval, or a step with gates. */
export const writesWorktree = (step: Step): boolean =>
  (step.kind !== 'review' && step.kind !== 'approval') || step.gates !== undefined

/** `needs` names earlier top-level steps, once each, and never inside a loop. */
export function needsRefErrors(workflow: Workflow): WorkflowError[] {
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
export function unneededOutput(workflow: Workflow, step: Step, index: number): WorkflowError[] {
  const earlier = workflow.steps.slice(0, index).map(one => one.id)
  return leaves(step.when).flatMap(({ node, path }) => {
    const output = node.output?.split('.')[0]?.split('/')[0]
    if (output === undefined || !earlier.includes(output)) return []
    if (ancestorsOf(step, workflow.steps).has(output)) return []
    return [
      errorAt(workflow, ['steps', step.id, 'when', ...path, 'output'], {
        problem: `'${output}' is not needed by this step`,
        fix: 'add it to needs',
      }),
    ]
  })
}

/** Steps that can run at once (neither needs the other) may not both write the worktree or set different board states. */
export function concurrentErrors(workflow: Workflow): WorkflowError[] {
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

export function needsErrors(workflow: Workflow): WorkflowError[] {
  return [...needsRefErrors(workflow), ...concurrentErrors(workflow)]
}
