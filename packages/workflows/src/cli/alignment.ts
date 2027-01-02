import { rethrowRunPause } from '../diagnosis'
import { checkAgentResult } from '../dispatch'
import { sameConflictPaths, validConflictPaths, type StepLaunch } from '../engine'
import { RESOLVE_CONFLICTS, isAlignmentSkill } from '../grammar'
import { kindByName, type StepResult } from '../kinds'
import type { HostOperation } from './workflow-facts'

export { isAlignmentSkill }

/** Configuration can install another skill for a step. Its declared alignment role still applies. */
export const alignmentRole = (declared: string | undefined, installed: string) =>
  declared !== undefined && isAlignmentSkill(declared) ? declared : installed

export type AlignmentFacts = {
  pr: number
  ref: string
  expectedHead: string
  baseRef: string
  baseSha: string
  remote: string
  repository: string
  paths?: readonly string[]
}

export async function alignmentFacts(
  operation: HostOperation,
  step: StepLaunch,
): Promise<AlignmentFacts> {
  const card = step.inputs['card']
  const expectedHead = step.inputs['gatedHead']
  const pr = step.inputs['pr']
  if (typeof card !== 'string' || typeof expectedHead !== 'string')
    throw new Error('missing alignment identity')
  const value = (await operation({
    action: 'pr-alignment',
    card,
    data: { expectedHead },
  })) as AlignmentFacts
  const sha = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v)
  const ref = (v: unknown) => typeof v === 'string' && /^refs\/heads\/[^\s]+$/.test(v)
  if (!value || String(value.pr) !== String(pr) || value.expectedHead !== expectedHead)
    throw new Error('unreadable alignment identity')
  if (
    ![value.expectedHead, value.baseSha].every(sha) ||
    ![value.ref, value.baseRef].every(ref) ||
    !/^[a-zA-Z0-9._-]+$/.test(value.remote)
  )
    throw new Error('unreadable alignment facts')
  return step.uses === RESOLVE_CONFLICTS ? resolutionFacts(step, value) : value
}

function resolutionFacts(step: StepLaunch, value: AlignmentFacts) {
  const original = step.inputs['alignmentFacts'] as AlignmentFacts | undefined
  const keys = ['pr', 'ref', 'expectedHead', 'baseRef', 'baseSha', 'remote', 'repository'] as const
  if (
    !original ||
    !validConflictPaths(original.paths) ||
    keys.some(key => original[key] !== value[key])
  )
    throw new Error('alignment facts changed before conflict resolution')
  return { ...value, paths: original.paths }
}

function validUpdated(
  result: StepResult,
  handoff: Record<string, unknown>,
  facts: AlignmentFacts,
): boolean {
  const head = handoff['newHead']
  return (
    result.status === 'ok' &&
    handoff['oldHead'] === facts.expectedHead &&
    typeof head === 'string' &&
    /^[0-9a-f]{40}$/.test(head) &&
    head !== facts.expectedHead &&
    handoff['baseSha'] === facts.baseSha &&
    (facts.paths === undefined || sameConflictPaths(handoff['paths'], facts.paths))
  )
}

function validFailure(
  result: StepResult,
  handoff: Record<string, unknown>,
  facts: AlignmentFacts,
): boolean {
  if (handoff['status'] === 'blocked')
    return (
      result.status === 'blocked' &&
      facts.paths !== undefined &&
      validConflictPaths(handoff['paths']) &&
      handoff['paths'].every(path => facts.paths!.includes(path))
    )
  if (result.status !== 'failed') return false
  if (handoff['status'] === 'conflict')
    return facts.paths === undefined && validConflictPaths(handoff['paths'])
  const reason = handoff['reason']
  return handoff['status'] === 'error' && typeof reason === 'string' && reason.length > 0
}

export function validAlignment(final: string, facts: AlignmentFacts): boolean {
  const checked = checkAgentResult(final, kindByName.generic)
  if (!checked.valid) return false
  const result: StepResult = checked.result
  try {
    const handoff = JSON.parse(String(result.handoff)) as Record<string, unknown>
    if (handoff['status'] !== result['result']) return false
    if (handoff['status'] === 'unchanged')
      return (
        facts.paths === undefined &&
        result.status === 'ok' &&
        handoff['head'] === facts.expectedHead
      )
    if (handoff['status'] === 'updated') return validUpdated(result, handoff, facts)
    return validFailure(result, handoff, facts)
  } catch {
    return false
  }
}

/** Both hosts bind a conflict to the observation made before launching align. */
export async function verifyAlignment(
  operation: HostOperation,
  step: StepLaunch,
  facts: AlignmentFacts | undefined,
  final: string,
): Promise<string> {
  if (facts && validAlignment(final, facts)) {
    const result: StepResult = checkAgentResult(final, kindByName.generic).result
    if (result['result'] === 'conflict')
      return '```json\n' + JSON.stringify({ ...result, alignmentFacts: facts }) + '\n```'
    if (result.status !== 'ok') return final
    const handoff = JSON.parse(String(result.handoff)) as { head?: string; newHead?: string }
    try {
      const observed = await operation({
        action: 'approval-target',
        card: String(step.inputs['card']),
      })
      const head = result['result'] === 'updated' ? handoff.newHead : handoff.head
      if (matchesAlignmentTarget(observed, facts.pr, head)) return final
    } catch (error) {
      rethrowRunPause(error)
      // A host read failure cannot confirm publication.
    }
  }
  return '```json\n{"status":"failed","summary":"Invalid alignment result","reason":"invalid-result"}\n```'
}

export function matchesAlignmentTarget(
  observed: unknown,
  pr: number,
  head: string | undefined,
): boolean {
  return (
    typeof observed === 'object' &&
    observed !== null &&
    'pr' in observed &&
    observed.pr === pr &&
    'head' in observed &&
    observed.head === head
  )
}
