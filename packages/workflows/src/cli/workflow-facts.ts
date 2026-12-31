import { join } from 'node:path'
import { HeadChangedError, type FactReader } from '../checks'
import { isCreditExhausted, rethrowRunPause } from '../diagnosis'
import { checkAgentResult } from '../dispatch'
import { stepKind } from '../kinds'
import type { Configuration } from '../configuration'
import type { Assignment } from '../grammar'
import type { StepLaunch } from '../engine'
import type { AgentLaunchResult, WorkflowHost } from '../host'
import type { HostProcess } from '../worktree/host-process'
import { fixedOperationTimeout, operationTimeout } from './workflow-facts-budget'

export type Operation = (action: string, card: string, data?: unknown) => Promise<unknown>
type Request = {
  action: string
  card: string
  data?: unknown
  timeout?: number
  onQuotaWait?: (ms: number) => void
  hostCommandTimeoutMs?: number | undefined
  signal?: AbortSignal
}
export type HostOperation = (request: Request) => Promise<unknown>

export type WorkflowCard = {
  readonly id: string
  readonly title: string | null
  readonly body: string
  readonly labels: readonly string[]
  readonly closed: boolean
  readonly boardState: string | null
  readonly boardError?: string
  readonly assignees?: readonly string[]
}

export async function readWorkflowCard(
  operation: HostOperation,
  card: string,
  owners = false,
): Promise<WorkflowCard> {
  if (!owners) {
    const view = (await operation({ action: 'workflow-card', card })) as
      | WorkflowCard
      | { error: string }
    if ('error' in view) throw new Error(view.error)
    return view
  }
  const { cards } = (await operation({
    action: 'workflow-cards',
    card: '',
    data: { cards: card },
  })) as { cards: readonly (WorkflowCard & { error?: string })[] }
  const [view] = cards
  if (view?.assignees === undefined)
    throw new Error(view?.error ?? `assignees unavailable for card ${card}`)
  return view
}

export function configuredHostTimeout(configuration?: Configuration): number | undefined {
  const seconds = configuration?.['host-command-timeout-seconds']
  return seconds === undefined ? undefined : seconds * 1000
}

function workflowPayload(action: string, data: unknown): { args: string[]; input?: string } {
  if (data === undefined) return { args: [] }
  const payload = JSON.stringify(data)
  // Listed issue bodies can exceed the OS limit for a single argument.
  if (
    action === 'workflow-cards' &&
    typeof data === 'object' &&
    data !== null &&
    'listedCards' in data
  )
    return { args: ['-'], input: payload }
  return { args: [payload] }
}

export class HostQuotaError extends Error {
  readonly kind = 'quota'
  constructor(
    readonly resetAt: number,
    readonly replaySafe: boolean,
  ) {
    super(`host quota resets at ${new Date(resetAt).toISOString()}`)
  }
}

/** The installed adapter can report the same signal in-process or through workflow-facts. */
export function isHostQuota(
  value: unknown,
): value is Pick<HostQuotaError, 'kind' | 'resetAt' | 'replaySafe'> {
  if (!value || typeof value !== 'object') return false
  const { kind, resetAt, replaySafe } = value as Record<string, unknown>
  return (
    kind === 'quota' &&
    typeof resetAt === 'number' &&
    Number.isSafeInteger(resetAt) &&
    resetAt > 0 &&
    resetAt <= 8.64e15 &&
    typeof replaySafe === 'boolean'
  )
}

function readQuota(stdout: string): HostQuotaError | undefined {
  try {
    const signal: unknown = JSON.parse(stdout)
    if (isHostQuota(signal)) return new HostQuotaError(signal.resetAt, signal.replaySafe)
  } catch {
    // A malformed response still reports the original process failure.
  }
  return undefined
}

/** A failed agent can be the first caller to encounter a spent host quota. */
export async function probeAgentQuota(
  operation: HostOperation,
  step: StepLaunch,
  outcome: AgentLaunchResult,
): Promise<number | undefined> {
  if ('sessionMissing' in outcome) return
  if ('fault' in outcome) {
    if (isCreditExhausted(outcome.fault)) return
  } else if (
    checkAgentResult(outcome.final, stepKind(step.kind, step.contract)).result.status !== 'failed'
  )
    return
  try {
    await operation({ action: 'quota', card: String(step.inputs['card'] ?? '') })
  } catch (error) {
    // Missing adapters and failed probes must preserve the original agent failure.
    rethrowRunPause(error)
    if (error instanceof HostQuotaError) return error.resetAt
  }
  return undefined
}

/** Call the installed host adapter without involving the agent. */
export async function runWorkflowOperation(
  runHostProcess: HostProcess,
  scriptDir: () => string,
  cwd: string,
  { action, card, data, timeout, hostCommandTimeoutMs, signal }: Request,
): Promise<unknown> {
  const script = join(scriptDir(), 'workflow-facts.mjs')
  const { args, ...stdin } = workflowPayload(action, data)
  const budget = operationTimeout(action, timeout, hostCommandTimeoutMs)
  const configurable = fixedOperationTimeout(action) === undefined
  const result = await runHostProcess(process.execPath, [script, action, card, ...args], cwd, {
    timeout: budget,
    ...stdin,
    ...(signal && { signal }),
    env: { PAIR_HOST_COMMAND_TIMEOUT_MS: configurable ? String(budget) : undefined },
  })
  signal?.throwIfAborted()
  return workflowResponse(result, budget, configurable)
}

function workflowResponse(
  result: Awaited<ReturnType<HostProcess>>,
  budget: number,
  configurable: boolean,
): unknown {
  if (result.timedOut)
    throw new Error(
      `host-transient: host command timed out after ${budget} ms.${configurable ? ' Set host-command-timeout-seconds in the workflow configuration to change the limit.' : ''}`,
    )
  if (result.status === 75) {
    const quota = readQuota(result.stdout)
    if (quota) throw quota
  }
  if (result.status !== 0)
    throw new Error(
      result.error?.message ?? (result.stderr.trim() || 'workflow host operation failed'),
    )
  return JSON.parse(result.stdout) as unknown
}

/** Applies assignment and returns a skip reason only when the card is held. */
export async function assignCard(
  operation: HostOperation,
  card: string,
  assign: Assignment,
  warn: (message: string) => void,
): Promise<string | undefined> {
  if (assign === 'none') return undefined
  try {
    const { status, owners, reason } = (await operation({
      action: 'assign-card',
      card,
      data: { assign },
    })) as { status?: string; owners?: string[]; reason?: string }
    if (status === 'assigned' || status === 'unchanged') return undefined
    if (status === 'held') {
      const held = `card held by ${owners?.join(', ') || 'another owner'}`
      const summary = reason ? `${held}: ${reason}` : held
      warn(`  Warning: card ${card} skipped — ${summary}`)
      return summary
    }
    throw new Error(reason ?? 'unreadable assignment result')
  } catch (error) {
    rethrowRunPause(error)
    warn(`  Warning: card ${card} assignment: ${(error as Error).message}`)
    return undefined
  }
}

/** The eligibility check of a host, through the PM adapter. `PAIR_RUN_ELIGIBILITY=off` removes it. */
export function cardEligibility(
  operation: HostOperation,
  worktree: string,
): Pick<WorkflowHost, 'eligibility'> {
  if (process.env['PAIR_RUN_ELIGIBILITY'] === 'off') return {}
  const read = async (card: string) => {
    const { cards } = (await operation({
      action: 'workflow-cards',
      card: '',
      data: { cards: card },
    })) as { cards: { closed?: unknown; assignees?: unknown; error?: string }[] }
    const { closed, assignees, error } = cards[0] ?? {}
    if (error !== undefined || typeof closed !== 'boolean' || !Array.isArray(assignees))
      throw new Error(error ?? `card facts unavailable for card ${card}`)
    return { closed, assignees: assignees as string[] }
  }
  return { eligibility: { worktree, read } }
}

function pinnedHead(action: string, pinHead: boolean, reviewedHead: unknown): string | undefined {
  if (!(action === 'base-update' || (pinHead && (action === 'ci' || action === 'review'))))
    return undefined
  if (typeof reviewedHead !== 'string' || !/^[0-9a-f]{40}$/.test(reviewedHead))
    throw new Error('unreadable reviewed head')
  return reviewedHead
}

function factRead(operation: HostOperation, step: StepLaunch) {
  const checks = step.with['checks']
  const reviewedHead = step.inputs['reviewedHead']
  const pinHead = Array.isArray(checks) && checks.includes('head-unchanged')
  const read = async (action: string, timeout?: number, onQuotaWait?: (ms: number) => void) => {
    const card = step.inputs['card']
    if (typeof card !== 'string' || card.length === 0) throw new Error('workflow card is missing')
    const expectedHead = pinnedHead(action, pinHead, reviewedHead)
    const value = await operation({
      action,
      card,
      ...(expectedHead !== undefined && { data: { expectedHead } }),
      ...(timeout === undefined ? {} : { timeout }),
      ...(onQuotaWait === undefined ? {} : { onQuotaWait }),
    })
    if (expectedHead !== undefined && isHeadChanged(value)) throw new HeadChangedError()
    return value
  }
  return read
}

export function stepFacts(operation: HostOperation, step: StepLaunch): FactReader {
  const read = factRead(operation, step)
  return {
    baseUpdate: async () => {
      const decision = await read('base-update')
      if (decision !== 'required' && decision !== 'current')
        throw new Error('unreadable base update policy')
      return decision
    },
    head: async () => {
      const head = await read('head')
      if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head))
        throw new Error('unreadable PR head')
      return head
    },
    reviewedHead: async () => {
      const head = step.inputs['reviewedHead']
      return typeof head === 'string' ? head : undefined
    },
    ci: async (timeout, onQuotaWait) => {
      const ci = await read('ci', timeout, onQuotaWait)
      if (ci !== 'green' && ci !== 'pending' && ci !== 'red') throw new Error('unreadable CI state')
      return ci
    },
    reviewApproved: async () => {
      const approved = await read('review')
      if (typeof approved !== 'boolean') throw new Error('unreadable review state')
      return approved
    },
    openPrerequisites: async () => {
      const ids = await read('prerequisites')
      if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))
        throw new Error('unreadable prerequisite state')
      return ids as string[]
    },
  }
}

const isHeadChanged = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  'headChanged' in value &&
  value.headChanged === true
