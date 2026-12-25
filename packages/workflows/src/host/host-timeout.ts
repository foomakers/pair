export function hostTimeoutMessage(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  const timeout =
    /^(?:workflow-(?:cards|dependencies): [0-9]+ of (?:[0-9]+|unknown) cards read: )?(host command timed out after [0-9]+ms)$/
  return timeout.exec(error.message)?.[1]
}
