import type { StepLaunch } from '../engine'
import type { StepResult } from '../kinds'
import { labelOps, planLabels } from '../kinds/labels'
import type { Operation } from './workflow-facts'

const failed = (reason: string, summary: string): StepResult => ({
  status: 'failed',
  reason,
  summary,
})

export function workflowLabels(call: Operation) {
  return async (step: StepLaunch): Promise<StepResult> => {
    const card = step.inputs['card']
    if (typeof card !== 'string' || card === '')
      return failed('invalid-inputs', 'Labels needs a card')
    const targetInput = step.with['target']
    const target =
      targetInput === undefined
        ? 'card'
        : targetInput === 'card' || targetInput === 'pr'
          ? targetInput
          : step.inputs[String(targetInput)]
    if (target !== 'card' && target !== 'pr')
      return failed('invalid-inputs', 'Labels target must be card or pr')
    const pr = step.inputs['pr']
    if (target === 'pr' && (typeof pr !== 'number' || !Number.isSafeInteger(pr) || pr < 1))
      return failed('invalid-inputs', 'PR labels needs a pull request')
    const ref = target === 'pr' ? String(pr) : card
    const { ops, missing } = labelOps(
      step.with,
      Object.keys(step.contract?.inputs?.properties ?? {}),
      step.inputs,
    )
    if (missing.length > 0)
      return failed('invalid-inputs', `Bound values missing or empty: ${missing.join(', ')}`)
    const current = (
      (await call(target === 'pr' ? 'pr-labels' : 'workflow-card', ref)) as { labels?: string[] }
    ).labels
    if (!Array.isArray(current))
      return failed(`${target}-unreadable`, `Could not read the labels of ${ref}`)
    const plan = planLabels(current, ops)
    if ('conflicts' in plan) return failed('invalid-inputs', plan.conflicts.join('; '))
    if (plan.add.length + plan.remove.length === 0)
      return { status: 'ok', summary: 'Labels already as wanted', added: [], removed: [] }
    return written(
      (await call(target === 'pr' ? 'label-pr' : 'label-card', ref, plan)) as Written,
      plan,
    )
  }
}

interface Written {
  added: string[]
  removed: string[]
  error: string | null
}

function written(done: Written, plan: { add: string[]; remove: string[] }): StepResult {
  if (done.error === null)
    return {
      status: 'ok',
      summary: `Labels +[${done.added}] -[${done.removed}]`,
      added: done.added,
      removed: done.removed,
    }
  const pending = (wanted: string[], applied: string[]) => wanted.filter(l => !applied.includes(l))
  return {
    status: 'failed',
    reason: done.error,
    summary: `Labels failed; applied +[${done.added}] -[${done.removed}], pending +[${pending(plan.add, done.added)}] -[${pending(plan.remove, done.removed)}]`,
  }
}
