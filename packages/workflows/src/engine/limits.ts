import type { PendingResult } from './types'

export interface RunLimits {
  readonly deadlineMs?: number
  readonly tokenBudget?: number
}

export type LimitReason = 'window-end' | 'budget-reached'

export const limitMessage = (reason: LimitReason) =>
  reason === 'window-end' ? 'window end' : 'limit reached: budget'

/** A reserved step stopped by the host, distinct from a process fault. */
export class RunLimitStop extends Error {
  constructor(
    readonly reason: LimitReason,
    /** What the step had already returned. */
    readonly pendingResult?: PendingResult,
    readonly launched = false,
  ) {
    super(limitMessage(reason))
  }
}

export function checkLaunch(limit?: () => LimitReason | undefined) {
  const reason = limit?.()
  if (reason) throw new RunLimitStop(reason)
}

/** The host supplies one absolute deadline and the known usage across this invocation. */
export function limitReached(
  now: number,
  spent: number,
  limits: RunLimits,
): LimitReason | undefined {
  if (limits.deadlineMs !== undefined && now >= limits.deadlineMs) return 'window-end'
  if (limits.tokenBudget !== undefined && spent >= limits.tokenBudget) return 'budget-reached'
  return undefined
}
