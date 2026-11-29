import { checkAgentResult } from '../dispatch'
import type { StepLaunch } from '../engine'
import { kindByName, type StepResult } from '../kinds'
import type { HostOperation } from './workflow-facts'

export type AlignmentFacts = {
  pr: number
  ref: string
  expectedHead: string
  baseRef: string
  baseSha: string
  remote: string
  repository: string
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
  return value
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
    handoff['baseSha'] === facts.baseSha
  )
}

function validFailure(result: StepResult, handoff: Record<string, unknown>): boolean {
  if (result.status !== 'failed') return false
  const paths = handoff['paths']
  if (handoff['status'] === 'conflict')
    return (
      Array.isArray(paths) &&
      paths.length > 0 &&
      paths.every(path => typeof path === 'string' && path.length > 0)
    )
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
      return result.status === 'ok' && handoff['head'] === facts.expectedHead
    if (handoff['status'] === 'updated') return validUpdated(result, handoff, facts)
    return validFailure(result, handoff)
  } catch {
    return false
  }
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
