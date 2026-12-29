import {
  ALIGN_PR,
  RESOLVE_CONFLICTS,
  isAlignmentSkill,
  type KindName,
  type Step,
  type Workflow,
} from '../grammar'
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
  if (!isAlignmentSkill(step.skill) || result['result'] !== 'updated') return state.latest
  const latest: Record<string, unknown> = {
    ...state.latest,
    head: (JSON.parse(result.handoff!) as { newHead: string }).newHead,
  }
  delete latest['reviewedHead']
  delete latest['reportPath']
  delete latest['verdict']
  delete latest['gatedHead']
  delete latest['approvedHead']
  delete latest['approvedBy']
  delete latest['approvedPr']
  return latest
}

export function alignmentConflict(state: RunStateFile, step: Step) {
  if (step.skill !== RESOLVE_CONFLICTS) return undefined
  const id = step.when?.output?.split('.')[0]
  return id ? state.steps[id]?.conflict : undefined
}

/** Names the paths still in conflict once a resolver has spent its attempts. */
export function exhaustedResolution(state: RunStateFile, step: Step): string | undefined {
  const conflict = alignmentConflict(state, step)
  const max = step.return?.max
  if (!conflict || max === undefined || (state.returns?.[step.id] ?? 0) < max) return undefined
  return `Conflict resolution reached ${max} attempts. Unresolved paths include ${describePaths(conflict.paths)}.`
}

/** Alignment aborted. Only the resolver spends a return attempt on this path. */
function saveConflict(state: RunStateFile, id: string, result: StepResult): RunStateFile {
  const saved = state.steps[id]!
  const conflict = result['alignmentFacts'] as NonNullable<typeof saved.conflict>
  return {
    ...state,
    steps: { ...state.steps, [id]: { ...saved, conflict } },
    returns: { ...state.returns, [id]: Math.max(0, (state.returns?.[id] ?? 0) - 1) },
  }
}

export function applyReturn(
  workflow: Workflow,
  state: RunStateFile,
  step: Step,
  result: StepResult,
): RunStateFile {
  const route = step.return
  if (route === undefined || result.status !== 'ok') return state
  if (step.skill === ALIGN_PR && result['result'] === 'conflict')
    return saveConflict(state, step.id, result)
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
  if (kind.name !== 'review') return state
  const tier = reviewTier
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

export function validConflictPaths(paths: unknown): paths is string[] {
  return (
    Array.isArray(paths) &&
    paths.length > 0 &&
    paths.every(path => typeof path === 'string' && path.length > 0) &&
    new Set(paths).size === paths.length
  )
}

export function sameConflictPaths(paths: unknown, expected: readonly string[]): paths is string[] {
  return (
    validConflictPaths(paths) &&
    paths.length === expected.length &&
    paths.every(path => expected.includes(path))
  )
}

export function describePaths(paths: readonly string[]) {
  return paths
    .map(path => '`' + JSON.stringify(path).slice(1, -1).replaceAll('`', '\\u0060') + '`')
    .join(', ')
}

const invalidAlignment = {
  status: 'failed',
  reason: 'invalid-result',
  summary: 'Alignment did not provide a valid published head.',
} as const

export function routeConflict(run: RunDirectory, step: Step, result: StepResult): StepResult {
  if (step.skill !== ALIGN_PR || result['result'] !== 'conflict' || result.status !== 'failed')
    return result
  const { steps } = frozenWorkflow(run)
  const resolver = steps.find(
    (one, index) => one.skill === RESOLVE_CONFLICTS && steps[index - 1]?.id === step.id,
  )
  if (!resolver) return result
  try {
    const { status, paths } = JSON.parse(result.handoff ?? '') as Record<string, unknown>
    if (status !== 'conflict' || !validConflictPaths(paths)) return result
    return {
      ...result,
      status: 'ok',
      summary: `Base conflict in ${describePaths(paths)}`,
      alignmentFacts: { ...(result['alignmentFacts'] as object), paths },
    }
  } catch {
    return result
  }
}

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
  if (step.return === undefined || !isAlignmentSkill(step.skill) || settled.status !== 'ok')
    return settled
  if (step.skill === ALIGN_PR && settled['result'] === 'unchanged') return settled
  if (settled['result'] !== 'updated' || !validAlignmentHead(settled, state))
    return invalidAlignment
  if (step.skill === ALIGN_PR) return settled
  return resolutionResult(settled, alignmentConflict(state, step)?.paths)
}

function resolutionResult(settled: StepResult, expected?: readonly string[]): StepResult {
  const { status, newHead, oldHead, paths } = JSON.parse(settled.handoff!) as Record<
    string,
    unknown
  >
  if (
    status !== 'updated' ||
    oldHead === newHead ||
    !expected ||
    !sameConflictPaths(paths, expected)
  )
    return invalidAlignment
  return {
    ...settled,
    summary: `Resolved base conflict in ${describePaths(paths)}. Restarting review at ${newHead}.`,
  }
}
