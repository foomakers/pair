/** Echoes the `HOST-RETRY:` lines a host script wrote on stderr, so a retried tracker call is visible. */
export function relayHostRetries(stderr: string): void {
  for (const line of stderr.split(/\r?\n/)) {
    if (
      /^HOST-RETRY: operation=(az|linear-graphql|gh:(?:api|issue|pr|repo|project):(?:read|write)) attempt=(\d+) outcome=(retry|recovered|permanent|exhausted)$/.test(
        line,
      )
    )
      console.log(`  ${line}`)
  }
}
