import { addressedSteps, errorAt, type Workflow, type WorkflowError } from '../grammar'
import { findKind, kindByName } from '../kinds'
import type { ValidationDeps } from './types'

/** A cited shipped/loop kind whose name a project kind file also takes: the file would be silently ignored. */
export function shadowedKindError(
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
export function kindErrors(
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

export function supervisorErrors(workflow: Workflow, deps: ValidationDeps): WorkflowError[] {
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
