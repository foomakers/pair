import type { Step, Workflow } from '../grammar'
import { matchesFanoutChild } from './fanout'
import { fanoutOf, inFanoutGroup } from './launch'
import { stepSettled } from './settle'
import type { LoopRecord, RunStateFile, StepState } from './types'

interface LoopProgress {
  readonly step: string
  readonly round: number
  readonly max: number
}

export interface RunProgress {
  readonly done: number
  readonly total: number
  readonly loops: readonly LoopProgress[]
}

function unitDone(step: Step, status: StepState | undefined): boolean {
  if (status === 'ok' || status === 'skipped') return true
  return step.kind === 'loop' && status === 'exhausted' && stepSettled(step, status)
}

function loopProgress(
  step: Step,
  status: StepState | undefined,
  loop: LoopRecord | undefined,
): LoopProgress | undefined {
  if (step.kind === 'loop' && status !== 'skipped' && loop !== undefined)
    return { step: step.id, round: loop.round, max: loop.max }
  return undefined
}

function fanoutProgress(
  parent: RunStateFile,
  { id, cards }: { id: string; cards: readonly string[] },
  group: readonly Step[],
  children: readonly RunStateFile[],
) {
  const incomplete = new Set(cards)
  const total = incomplete.size
  for (const child of children) {
    if (
      incomplete.has(child.card) &&
      matchesFanoutChild(parent, child, id) &&
      group.every(step => unitDone(step, child.steps[step.id]?.state))
    )
      incomplete.delete(child.card)
  }
  return { done: total - incomplete.size, total }
}

/** Count units using the frozen workflow and matching fan-out child snapshots. */
export function progress(
  workflow: Workflow,
  state: RunStateFile,
  children: readonly RunStateFile[] = [],
): RunProgress {
  const childRoot = workflow.steps.find(step => step.id === state.fanoutChild)
  const steps = workflow.steps.filter(
    step => !step.entry && (childRoot === undefined || inFanoutGroup(childRoot, step)),
  )
  const counted = new Set<string>()
  let done = 0
  let total = 0
  const loops: LoopProgress[] = []

  for (const step of steps) {
    if (counted.has(step.id)) continue
    const { each } = fanoutOf(state, workflow, step)
    if (each !== undefined) {
      const group = steps.filter(member => inFanoutGroup(step, member))
      group.forEach(member => counted.add(member.id))
      const cards = fanoutProgress(state, { id: step.id, cards: each.cards }, group, children)
      done += cards.done
      total += cards.total
      continue
    }
    total++
    const status = state.steps[step.id]?.state
    if (unitDone(step, status)) done++
    const loop = loopProgress(step, status, state.loops?.[step.id])
    if (loop !== undefined) loops.push(loop)
  }

  return { done, total, loops }
}
