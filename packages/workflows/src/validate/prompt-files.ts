import { dirname, isAbsolute, relative, resolve } from 'node:path'
import {
  errorAt,
  type Prompt,
  type Step,
  type Workflow,
  type WorkflowError,
} from '../grammar'
import { promptLengthErrors } from '../grammar/parse'
import type { ValidationDeps } from './types'

type Origins = Readonly<Record<string, { readonly file: string }>>

/** The file `file` names, read relative to the workflow file that declares it, inside the project root. */
export function declaredFile(
  declaring: string,
  file: string,
  deps: Pick<ValidationDeps, 'projectRoot'>,
): string | undefined {
  const root = resolve(deps.projectRoot ?? '.')
  const path = resolve(root, dirname(declaring), file)
  const inside = relative(root, path)
  return inside.startsWith('..') || isAbsolute(inside) ? undefined : path
}

/** The text of a `file` prompt, or the error naming its file, line and key. */
function readPrompt(
  { workflow, at, declaring }: { workflow: Workflow; at: readonly string[]; declaring: string },
  prompt: Prompt & { readonly file: string },
  deps: ValidationDeps,
): { readonly text: string; readonly file: string } | WorkflowError[] {
  const fail = (problem: string, fix: string) => [errorAt(workflow, at, { problem, fix })]
  const file = declaredFile(declaring, prompt.file, deps)
  if (file === undefined)
    return fail(
      `prompt file ${prompt.file} is outside the project root`,
      'move the file inside the project',
    )
  const text = deps.readFile?.(file)
  if (text === undefined || text.trim() === '')
    return fail(
      `prompt file ${prompt.file} ${text === undefined ? 'not found' : 'is empty'}`,
      `create it next to ${declaring}, or fix the path`,
    )
  const long = promptLengthErrors(workflow, at, text)
  return long.length > 0 ? long : { text, file }
}

/** Reads the `file` prompts of every step into `text`; an unreadable one is an error naming file, line and key. */
export function resolvePromptFiles(
  workflow: Workflow,
  origins: Origins | undefined,
  deps: ValidationDeps,
): { readonly workflow: Workflow; readonly errors: WorkflowError[] } {
  const errors: WorkflowError[] = []
  const visit = (step: Step, path: readonly string[]): Step => {
    const children = step.steps?.map(child => visit(child, [...path, 'steps', child.id]))
    const next = children === undefined ? step : { ...step, steps: children }
    const { prompt } = step
    if (prompt?.file === undefined || prompt.text !== undefined) return next
    const declaring = origins?.[path.join('.')]?.file ?? workflow.file
    const where = { workflow, at: [...path, 'prompt', 'file'], declaring }
    const read = readPrompt(where, { ...prompt, file: prompt.file }, deps)
    if (Array.isArray(read)) {
      errors.push(...read)
      return next
    }
    return { ...next, prompt: { ...prompt, ...read } }
  }
  const steps = workflow.steps.map(step => visit(step, ['steps', step.id]))
  return { workflow: { ...workflow, steps }, errors }
}
