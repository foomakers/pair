import { parseWorkflow, type WorkflowError } from '../grammar'
import { expand } from '../expand'
import { projectKindFinder, useProjectKinds } from '../kinds'
import { contextWarnings } from './context-warnings'
import { escalationWarnings } from './escalation-warnings'
import { coherenceErrors, resumeRouteErrors } from './coherence'
import { kindErrors, supervisorErrors } from './kinds'
import { needsErrors } from './needs'
import { checkWorkflowSkills } from './skills'
import type { Validation, ValidationDeps, WorkflowSkillContext } from './types'
import { mergeWarnings, riskWarnings, warnings } from './warnings'

/** Attaches the include origin of the nearest keyed ancestor to an error. */
export function originLocator(parsed: object) {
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
