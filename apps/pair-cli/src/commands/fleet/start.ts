import { randomUUID } from 'crypto'
import type { FileSystemService } from '@pair/content-ops'
import { connectionFile, readConnection, sendEvents } from '../../fleet/connection'
import { lockMachine, writeState } from '../../fleet/runner/local'
import { PROTOCOLS, runRunner, type RunnerUpdate } from '../../fleet/runner/loop'
import { ENGINES } from '../run/engines'
import { createExecutableProbe } from '../run/path-probe'

const describeUpdate = ({ status, detail }: RunnerUpdate): string =>
  `Fleet ${status}${detail === undefined ? '' : `: ${detail}`}`

/** Keeps this machine connected to the hub, in the foreground, until `stop`. */
export async function startRunner(
  fs: FileSystemService,
  { version, stop }: { version: string; stop: AbortSignal },
): Promise<number> {
  if (!fs.existsSync(connectionFile(fs))) {
    throw new Error(
      'This machine is not connected. Run `pair-cli fleet connect --hub <url> --code <code>` first',
    )
  }
  const connection = await readConnection(fs)
  const { hub, runnerId } = connection
  const unlock = await lockMachine(fs)
  try {
    const bootId = randomUUID()
    let shown = ''
    const report = async (update: RunnerUpdate) => {
      await writeState(fs, { hub, runnerId, bootId, ...update })
      const line = describeUpdate(update)
      if (line !== shown) console.log((shown = line))
    }
    console.log(`Connecting to ${hub} as ${runnerId}`)
    await report({ status: 'starting' })
    const probe = createExecutableProbe(fs)
    const end = await runRunner({
      runnerId,
      bootId,
      hello: {
        protocol: PROTOCOLS,
        cliVersion: version,
        engines: Object.values(ENGINES)
          .filter(({ command }) => probe(command))
          .map(({ id }) => id),
        repos: [],
        // The hub cannot launch runs on this machine.
        slots: 0,
      },
      activeRuns: () => 0,
      send: events => sendEvents(connection, events),
      report,
      stop,
    })
    await report(end)
    return end.status === 'stopped' ? 0 : 1
  } finally {
    await unlock()
  }
}
