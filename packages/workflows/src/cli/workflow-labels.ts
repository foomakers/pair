import type { StepLaunch } from '../engine'
import type { StepResult } from '../kinds'
import { labelOps, planLabels } from '../kinds/labels'
import type { Operation } from './workflow-facts'

const failed = (reason: string, summary: string): StepResult => ({
  status: 'failed',
  reason,
  summary,
})

function labelDestination(step: StepLaunch) {
  const option = step.with['target'] ?? 'card'
  const target = ['card', 'pr'].includes(String(option)) ? option : step.inputs[String(option)]
  if (target === 'card') {
    const card = step.inputs['card']
    return typeof card === 'string' && card !== ''
      ? { target, ref: card, read: 'workflow-card', write: 'label-card' }
      : failed('invalid-inputs', 'Labels needs a card')
  }
  if (target === 'pr') {
    const pr = step.inputs['pr']
    return typeof pr === 'number' && Number.isSafeInteger(pr) && pr > 0
      ? { target, ref: String(pr), read: 'pr-labels', write: 'label-pr' }
      : failed('invalid-inputs', 'PR labels needs a pull request')
  }
  return failed('invalid-inputs', 'Labels target must be card or pr')
}

export function workflowLabels(call: Operation) {
  return async (step: StepLaunch): Promise<StepResult> => {
    const destination = labelDestination(step)
    if ('status' in destination) return destination
    const { target, ref, read, write } = destination
    const { ops, missing } = labelOps(
      step.with,
      Object.keys(step.contract?.inputs?.properties ?? {}),
      step.inputs,
    )
    if (missing.length > 0)
      return failed('invalid-inputs', `Bound values missing or empty: ${missing.join(', ')}`)
    const current = ((await call(read, ref)) as { labels?: string[] }).labels
    if (!Array.isArray(current))
      return failed(`${target}-unreadable`, `Could not read the labels of ${ref}`)
    const plan = planLabels(current, ops)
    if ('conflicts' in plan) return failed('invalid-inputs', plan.conflicts.join('; '))
    if (plan.add.length + plan.remove.length === 0)
      return { status: 'ok', summary: 'Labels already as wanted', added: [], removed: [] }
    return written((await call(write, ref, plan)) as Written, plan)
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
