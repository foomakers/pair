import type { HostProcessResult } from '@pair/workflows/cli'

/** Module-lane stand-in for `runHostProcess`: gate commands the tests register are `true`/`false`; no process is started. */
export const fakeHostProcess = async (
  bin: string,
  args: readonly string[],
): Promise<HostProcessResult> => {
  const command = bin === 'sh' && args[0] === '-c' ? args[1] : undefined
  if (command === 'true') return { status: 0, stdout: '', stderr: '' }
  if (command === 'false') return { status: 1, stdout: '', stderr: '' }
  throw new Error(`fakeHostProcess: unexpected host command ${[bin, ...args].join(' ')}`)
}
