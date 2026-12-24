import { basename, dirname, join } from 'node:path'
import { type StepResult } from '../kinds'
import { start } from './start'
import { frozenWorkflow, requireState, writeAtomic, writeState } from './store'
import {
  FROZEN_CONFIGURATION,
  FROZEN_WORKFLOW,
  type RunDirectory,
  type RunStateFile,
  STATE_FILE,
  type StepLaunch,
} from './types'

/** Settle a reserved empty fan-out without manufacturing an agent result. */
export async function skipEmptyFanout(run: RunDirectory, step: StepLaunch): Promise<void> {
  if (step.each === undefined || step.each.cards.length !== 0)
    throw new Error('Only an empty fan-out may be skipped')
  const state = requireState(run)
  if (state.steps[step.id]?.state !== 'running') throw new Error('Fan-out is not running')
  const group = Object.fromEntries(
    (step.each.steps ?? [])
      .filter(id => id !== step.id)
      .map(id => [id, { state: 'skipped' as const, summary: 'no cards produced' }]),
  )
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      ...group,
      [step.id]: { ...state.steps[step.id], state: 'skipped', summary: 'no cards produced' },
    },
  })
}

/** Settle the rest of an expanded include after its child runs finish. */
export async function finishFanoutGroup(run: RunDirectory, step: StepLaunch): Promise<void> {
  const ids = (step.each?.steps ?? []).filter(id => id !== step.id)
  if (!ids.length) return
  const state = requireState(run)
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      ...Object.fromEntries(
        ids.map(id => [id, { state: 'skipped', summary: 'executed in child runs' }]),
      ),
    },
  })
}

/** Record the host's aggregate outcome, which is not an individual step-kind result. */
export async function recordFanout(
  run: RunDirectory,
  step: StepLaunch,
  result: StepResult,
): Promise<void> {
  const state = requireState(run)
  if (state.steps[step.id]?.state !== 'running') throw new Error('Fan-out is not running')
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      [step.id]: {
        ...state.steps[step.id],
        state: result.status,
        summary: result.summary,
        ...(result.reason && { reason: result.reason }),
      },
    },
  })
}

export async function copyFanoutFiles(parent: RunDirectory, child: RunDirectory, text: string) {
  await parent.files.mkdir(child.dir, { recursive: true })
  await writeAtomic(parent.files, join(child.dir, FROZEN_WORKFLOW), text)
  const configuration = join(parent.dir, FROZEN_CONFIGURATION)
  if (parent.files.existsSync(configuration))
    await writeAtomic(
      parent.files,
      join(child.dir, FROZEN_CONFIGURATION),
      parent.files.readFileSync(configuration),
    )
}

/** The child shares the parent's files and plan. */
const childRun = (parent: RunDirectory, name: string): RunDirectory => ({
  files: parent.files,
  dir: join(dirname(parent.dir), name),
  ...(parent.plan !== undefined && { plan: parent.plan }),
})

/** A child can be reused by any parent with the same snapshot and fan-out step. */
export const matchesFanoutChild = (parent: RunStateFile, child: RunStateFile, step: string) =>
  child.fanoutChild === step && child.workflow.hash === parent.workflow.hash

/** Open a durable child run for one card and one fan-out step. */
export async function openFanoutRun(
  parent: RunDirectory,
  step: StepLaunch,
  card: string,
): Promise<RunDirectory> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(card) || card.includes('..'))
    throw new Error(`card-invalid: ${card}`)
  const state = requireState(parent)
  const workflow = frozenWorkflow(parent)
  const child = childRun(parent, `${workflow.name}-${card}`)
  const text = parent.files.readFileSync(join(parent.dir, FROZEN_WORKFLOW))
  if (parent.files.existsSync(join(child.dir, STATE_FILE))) {
    const saved = requireState(child)
    if (saved.card !== card || !matchesFanoutChild(state, saved, step.id))
      throw new Error(`fanout-run-conflict: ${child.dir}`)
    await start(child, { text, file: FROZEN_WORKFLOW }, { card })
    return child
  }
  await copyFanoutFiles(parent, child, text)
  const index = workflow.steps.findIndex(candidate => candidate.id === step.id)
  if (index < 0) throw new Error(`fanout-step-missing: ${step.id}`)
  const group = new Set(step.each?.steps ?? [step.id])
  const steps = Object.fromEntries(
    workflow.steps.map((candidate, i) => [
      candidate.id,
      i < index
        ? state.steps[candidate.id]
        : { state: group.has(candidate.id) ? 'pending' : 'skipped' },
    ]),
  ) as RunStateFile['steps']
  await writeState(child, {
    ...state,
    // The child checks its own card: the parent's facts and boundaries stay behind.
    eligibility: undefined,
    card,
    fanoutChild: step.id,
    parentRun: basename(parent.dir),
    steps,
  })
  return child
}
