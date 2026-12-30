export function hostTimeoutMessage(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  const timeout =
    /^(?:workflow-(?:cards|dependencies): [0-9]+ of (?:[0-9]+|unknown) cards read: )?(?:host-transient: )?host command timed out after ([0-9]+)\s?ms\.?$/
  const match = timeout.exec(error.message)
  return match ? `host command timed out after ${match[1]}ms` : undefined
}
