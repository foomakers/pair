export const DEFAULT_HOST_COMMAND_TIMEOUT_MS = 30_000

/** Fixed limits for compound PM operations. */
export function fixedOperationTimeout(action: string): number | undefined {
  if (action === 'merge') return 180_000
  if (action === 'ci' || action === 'workflow-cards' || action === 'workflow-dependencies')
    return 180_000
  // These reads resolve the PR link and can traverse several pages of host facts.
  if (action === 'head' || action === 'approval-answers') return 60_000
  return undefined
}

/** Post-merge closure performs several host operations; individual reads stay bounded. */
export function operationTimeout(
  action: string,
  timeout?: number,
  hostCommandTimeoutMs = DEFAULT_HOST_COMMAND_TIMEOUT_MS,
): number {
  if (action === 'merge') return 180_000
  const cap = fixedOperationTimeout(action) ?? hostCommandTimeoutMs
  return Math.min(timeout ?? cap, cap)
}
