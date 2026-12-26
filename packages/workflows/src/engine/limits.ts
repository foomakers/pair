export interface RunLimits {
  readonly deadlineMs?: number
  readonly tokenBudget?: number
}

export type LimitReason = 'window-end' | 'budget-reached'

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
