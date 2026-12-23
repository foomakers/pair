import type { Step, Workflow } from '../grammar'
import { stepSettled } from './settle'
import type { RunStateFile, StepState } from './types'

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
  if (status === 'ok') return true
  if (step.kind === 'loop') return status === 'exhausted' && stepSettled(step, status)
  return status === 'skipped'
}

/** Count units in the frozen, expanded workflow using their current recorded state. */
export function progress(workflow: Workflow, state: RunStateFile): RunProgress {
  let done = 0
  let total = 0
  const loops: LoopProgress[] = []

  for (const step of workflow.steps) {
    if (step.entry) continue
    total++
    if (unitDone(step, state.steps[step.id]?.state)) done++
    if (step.kind === 'loop') {
      const loop = state.loops?.[step.id]
      if (loop !== undefined) loops.push({ step: step.id, round: loop.round, max: loop.max })
    }
  }

  return { done, total, loops }
}
