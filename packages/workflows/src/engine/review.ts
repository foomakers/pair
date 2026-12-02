import { type KindName, type Step, type Workflow } from '../grammar'
import { type StepResult } from '../kinds'
import { workflowInputs } from './outputs'
import { stepSettled } from './settle'
import { frozenWorkflow } from './store'
import {
  type FindingCounts,
  type Progress,
  type RecordOptions,
  type RunDirectory,
  type RunStateFile,
  executionHistory,
} from './types'

export function reviewFindingCounts(
  step: Step,
  outputs: Record<string, unknown>,
  state: RunStateFile,
): FindingCounts | undefined {
  const findings = outputs['findings']
  if (step.kind !== 'review' || !Array.isArray(findings)) return undefined
  const prior = state.latest?.['findings']
  return {
    open: findings.length,
    blockingOpen: findings.filter(one => one.blocking === true).length,
    resolved: Array.isArray(prior)
      ? prior.filter((old: { id: string }) => !findings.some(one => one.id === old.id)).length
      : 0,
    new: findings.filter(one => !Array.isArray(prior) || !prior.some(old => old.id === one.id))
      .length,
  }
}

export function countsHistory(
  state: RunStateFile,
  id: string,
  round: number | undefined,
  counts?: FindingCounts,
) {
  if (counts === undefined || round === undefined) return state.findingCounts
  return { ...state.findingCounts, [id]: { ...state.findingCounts?.[id], [round]: counts } }
}

export function reviewOrigins(step: Step, result: StepResult, state: RunStateFile): StepResult {
  const prior = state.latest?.['findings']
  if (step.kind !== 'review' || !Array.isArray(result['findings'])) return result
  return {
    ...result,
    findings: result['findings'].map(one => ({
      ...one,
      origin: Array.isArray(prior) && prior.some(old => old.id === one.id) ? 'carried' : 'new',
    })),
  }
}

export function alignmentLatest(state: RunStateFile, step: Step, result: StepResult) {
  if (step.skill !== 'pair-capability-align-pr' || result['result'] !== 'updated')
    return state.latest
  const latest: Record<string, unknown> = {
    ...state.latest,
    head: (JSON.parse(result.handoff!) as { newHead: string }).newHead,
  }
  delete latest['reviewedHead']
  delete latest['reportPath']
  delete latest['verdict']
  return latest
}

export function applyReturn(
  workflow: Workflow,
  state: RunStateFile,
  step: Step,
  result: StepResult,
): RunStateFile {
  const route = step.return
  if (route === undefined || result.status !== 'ok') return state
  const unchanged = route.unchanged !== undefined && result['result'] === 'unchanged'
  const from = workflow.steps.findIndex(
    candidate => candidate.id === (unchanged ? route.unchanged : route.step),
  )
  const steps = { ...state.steps }
  for (const target of workflow.steps.slice(from)) {
    steps[target.id] = { state: 'pending', ...executionHistory(steps[target.id]) }
    for (const child of target.steps ?? []) {
      const id = `${target.id}/${child.id}`
      steps[id] = { state: 'pending', ...executionHistory(steps[id]) }
    }
  }
  const latest = alignmentLatest(state, step, result)
  return {
    ...state,
    steps,
    ...(latest !== undefined && { latest }),
    unchangedReturns: { ...state.unchangedReturns, [step.id]: unchanged },
  }
}

export const eligibleRiskResult = (kind: KindName, result: StepResult) =>
  result.status === 'ok' ||
  (kind === 'review' && result.status === 'failed' && result['verdict'] === 'changes-requested')

export function withClassifiedPrRisk(
  run: RunDirectory,
  state: RunStateFile,
  outer: Step | undefined,
  {
    kind,
    result,
    reviewTier,
  }: { kind: { name: KindName }; result: StepResult; reviewTier?: string | undefined },
): RunStateFile {
  if (kind.name !== 'classify' && kind.name !== 'review') return state
  const tier = kind.name === 'review' ? reviewTier : result['tier']
  if (outer === undefined || typeof tier !== 'string') return state
  if (!eligibleRiskResult(kind.name, result)) return state
  if (!['green', 'yellow', 'red'].includes(tier)) return state
  const inputs = workflowInputs(state, frozenWorkflow(run), outer)
  const { pr, head } = inputs
  return typeof pr === 'number' && typeof head === 'string'
    ? { ...state, prRisk: { pr, head, tier } }
    : state
}

export async function classifiedAfterRecord(
  run: RunDirectory,
  state: RunStateFile,
  outer: Step | undefined,
  data: {
    kind: { name: KindName }
    result: StepResult
    progress: Progress
    options: RecordOptions
  },
) {
  const { kind, result, progress, options } = data
  const loopState = outer?.kind === 'loop' ? progress.steps[outer.id]?.state : undefined
  const stops = outer !== undefined && loopState === 'exhausted' && !stepSettled(outer, loopState)
  const reviewTier =
    options.readPrRiskTier && !stops
      ? await options.readPrRiskTier(loopState === 'ok' || loopState === 'exhausted')
      : options.prRiskTier
  return withClassifiedPrRisk(run, state, outer, { kind, result, reviewTier })
}

/**
 * Records the result of a step: validated against its kind (a result that breaks the contract is
 * recorded `failed`, `invalid-result`), written to `steps/<id>/result.json`, then to `state.json`.
 * `output` is the agent's final message, kept as `steps/<id>/output.log`. The executing host and
 * engine identity go into `state.json`, including when a different host confirms a staged result.
 */
export function validAlignmentHead(settled: StepResult, state: RunStateFile): boolean {
  try {
    const handoff = JSON.parse(settled.handoff ?? '') as Record<string, unknown>
    return (
      handoff['oldHead'] === state.latest?.['head'] &&
      typeof handoff['newHead'] === 'string' &&
      /^[0-9a-f]{40}$/.test(handoff['newHead'])
    )
  } catch {
    return false
  }
}

export function alignmentResult(step: Step, settled: StepResult, state: RunStateFile): StepResult {
  if (
    step.return === undefined ||
    step.skill !== 'pair-capability-align-pr' ||
    settled.status !== 'ok' ||
    settled['result'] !== 'updated' ||
    validAlignmentHead(settled, state)
  )
    return settled
  return {
    status: 'failed',
    reason: 'invalid-result',
    summary: 'Alignment did not provide a valid published head.',
  }
}
