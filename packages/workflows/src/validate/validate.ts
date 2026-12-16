import { type Workflow, type WorkflowError, workflowEdges } from '../grammar'
import { parseWorkflow } from '../grammar/parse'
import { expand } from '../expand'
import { projectKindFinder, useProjectKinds } from '../kinds'
import { contextWarnings } from './context-warnings'
import { escalationWarnings } from './escalation-warnings'
import { coherenceErrors, resumeRouteErrors } from './coherence'
import { kindErrors, supervisorErrors } from './kinds'
import { needsErrors } from './needs'
import { resolvePromptFiles } from './prompt-files'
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

const useKinds = (deps: ValidationDeps) => {
  const kinds = projectKindFinder(deps.projectKind ?? (() => undefined), deps.isSafeText)
  useProjectKinds(kinds.find)
  return kinds
}

/**
 * The one validator: form (the grammar) then coherence (skills, inputs, options, gate keys).
 * `pair run <workflow>` calls it before any launch, and `--dry-run` calls nothing else.
 */
export function validate(text: string, file: string, deps: ValidationDeps): Validation {
  const kinds = useKinds(deps)
  const parsed = deps.resolveWorkflow
    ? expand(
        { text, file },
        deps.resolveWorkflow,
        deps.deferSkillProbe ? undefined : deps.skillExists,
        deps.params,
      )
    : parseWorkflow(text, file, false, { sources: deps.params ?? {} })
  if (parsed.workflow === undefined) return { errors: parsed.errors, warnings: [] }
  return validatePlan(parsed.workflow, deps, parsed, kinds)
}

/**
 * The semantic checks of any plan, whatever syntax built it: errors name the file and line the plan
 * carries. `parsed` adds the include origins of an expanded source.
 */
export function validatePlan(
  plan: Workflow,
  deps: ValidationDeps,
  parsed: object = {},
  kinds = useKinds(deps),
): Validation {
  const locate = originLocator(parsed)
  const files = resolvePromptFiles(
    plan,
    'origins' in parsed ? (parsed.origins as Parameters<typeof resolvePromptFiles>[1]) : undefined,
    deps,
  )
  if (files.errors.length > 0) return { errors: files.errors.map(locate), warnings: [] }
  const { workflow } = files
  const unknown = kindErrors(workflow, deps, kinds.errors())
  const errors =
    unknown.length > 0
      ? unknown.map(locate)
      : [
          ...coherenceErrors(workflow, deps),
          ...resumeRouteErrors(workflow),
          ...supervisorErrors(workflow, deps),
          ...needsErrors(workflow),
        ].map(locate)
  return errors.length > 0
    ? { errors, warnings: [] }
    : {
        workflow,
        edges: workflowEdges(workflow.steps),
        errors: [],
        ...(deps.deferSkillProbe && {
          checkSkills: (context: WorkflowSkillContext) => [
            ...('includeClashes' in parsed && typeof parsed.includeClashes === 'function'
              ? (parsed.includeClashes as (exists: (name: string) => boolean) => WorkflowError[])(
                  name => context.skillExists(name, context.engine),
                )
              : []),
            ...checkWorkflowSkills(workflow, context).map(locate),
          ],
        }),
        warnings: [
          ...warnings(workflow),
          ...riskWarnings(workflow),
          ...escalationWarnings(workflow, deps.canCommentOnCard),
          ...mergeWarnings(workflow),
          ...contextWarnings(workflow, deps.resume),
        ].map(locate),
      }
}
