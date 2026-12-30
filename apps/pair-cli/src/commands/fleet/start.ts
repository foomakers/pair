import { randomUUID } from 'crypto'
import type { FileSystemService } from '@pair/content-ops'
import { connectionFile, readConnection, sendEvents, type Connection } from '../../fleet/connection'
import { createOutboxSender, openOutbox } from '../../fleet/projection/outbox'
import { lockMachine, savedState, writeState } from '../../fleet/runner/local'
import { PROTOCOLS, runRunner, type RunnerUpdate } from '../../fleet/runner/loop'
import { trackRepo } from '../../fleet/runner/repos'
import { loadProjectPatterns } from '../../fleet/redaction/project-patterns'
import { ENGINES } from '../run/engines'
import { createExecutableProbe } from '../run/path-probe'
import { ignoreFleetSettings } from './enrollment'

const describeUpdate = ({ status, detail }: RunnerUpdate): string =>
  `Fleet ${status}${detail === undefined ? '' : `: ${detail}`}`

/** Follows `path` too and returns the names of every followed repository. */
async function followRepo(fs: FileSystemService, path: string): Promise<string[]> {
  const repos = await trackRepo(fs, path)
  // Fails closed: no event leaves a machine whose redaction patterns are invalid.
  for (const tracked of repos) loadProjectPatterns(tracked.path, fs)
  await ignoreFleetSettings(fs, repos.at(-1)!.path)
  return [...new Set(repos.map(tracked => tracked.repo))]
}

export async function requireConnection(fs: FileSystemService): Promise<Connection> {
  if (!fs.existsSync(connectionFile(fs))) {
    throw new Error(
      'This machine is not connected. Run `pair-cli fleet connect --hub <url> --code <code>` first',
    )
  }
  return readConnection(fs)
}

function reportRunner(
  fs: FileSystemService,
  identity: { hub: string; runnerId: string; bootId: string },
) {
  let shown = ''
  return async (update: RunnerUpdate) => {
    await writeState(fs, { ...identity, ...update })
    const line = describeUpdate(update)
    if (line !== shown) console.log((shown = line))
  }
}

/** Keeps this machine connected to the hub, in the foreground, until `stop`. */
export async function startRunner(
  fs: FileSystemService,
  { repo, version, stop }: { repo: string; version: string; stop: AbortSignal },
): Promise<number> {
  const connection = await requireConnection(fs)
  const { hub, runnerId } = connection
  const unlock = await lockMachine(fs)
  try {
    const repos = await followRepo(fs, repo)
    const bootId = randomUUID()
    const lastAck = savedState(fs, hub, runnerId)?.lastAck
    const resumed = lastAck ? { lastAck } : {}
    const report = reportRunner(fs, { hub, runnerId, bootId })
    console.log(`Connecting to ${hub} as ${runnerId}`)
    await report({ status: 'starting', ...resumed })
    const probe = createExecutableProbe(fs)
    const sender = createOutboxSender(
      () => openOutbox(fs, { hub, runnerId }),
      events => sendEvents(connection, events),
    )
    const end = await runRunner({
      runnerId,
      bootId,
      hello: {
        protocol: PROTOCOLS,
        cliVersion: version,
        engines: Object.values(ENGINES)
          .filter(({ command }) => probe(command))
          .map(({ id }) => id),
        repos,
        // The hub cannot launch runs on this machine.
        slots: 0,
      },
      ...resumed,
      activeRuns: () => 0,
      send: sender.send,
      projection: sender,
      report,
      stop,
    })
    await report(end)
    return end.status === 'stopped' ? 0 : 1
  } finally {
    await unlock()
  }
}
