import { randomUUID } from 'crypto'
import { resolve } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import { resolveWorkingPathOverride } from '@pair/workflows/cli'
import { loadConfigWithOverrides } from '#config'
import { connectionFile, readConnection, sendEvents, type Connection } from '../../fleet/connection'
import { startLogRequests } from '../../fleet/logs/runner'
import { createOutboxSender, openOutbox } from '../../fleet/projection/outbox'
import { watchProjection } from '../../fleet/projection/watcher'
import { FLEET_V2_RESYNC, type FleetWireEvent } from '../../fleet/protocol'
import { lockMachine, savedState, writeState } from '../../fleet/runner/local'
import {
  PROTOCOLS,
  runRunner,
  runnerEnvelope,
  type RunnerOptions,
  type RunnerUpdate,
} from '../../fleet/runner/loop'
import { trackRepo } from '../../fleet/runner/repos'
import { loadProjectPatterns } from '../../fleet/redaction/project-patterns'
import { ENGINES } from '../run/engines'
import { mainCheckoutOrCwd } from '../run/main-checkout'
import { createExecutableProbe } from '../run/path-probe'
import { ignoreFleetSettings } from './enrollment'

const describeUpdate = ({ status, detail }: RunnerUpdate): string =>
  `Fleet ${status}${detail === undefined ? '' : `: ${detail}`}`

/** Follows `path` too and resolves every repo's local projection sources. */
async function followRepo(fs: FileSystemService, path: string) {
  const repos = await trackRepo(fs, path, { checkout: mainCheckoutOrCwd })
  // Fails closed: no event leaves a machine whose redaction patterns are invalid.
  for (const tracked of repos) loadProjectPatterns(tracked.path, fs)
  await ignoreFleetSettings(fs, repos.at(-1)!.path)
  return repos.map(tracked => {
    const { config } = loadConfigWithOverrides(fs, { projectRoot: tracked.path })
    return {
      ...tracked,
      telemetry: resolve(tracked.path, resolveWorkingPathOverride(config), 'telemetry'),
    }
  })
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
  let current: RunnerUpdate = { status: 'starting' }
  let projectionError: string | undefined
  let writes = Promise.resolve()
  function publish() {
    const detail = [current.detail, projectionError].filter(Boolean).join(' | ')
    const update = { ...current, ...(detail && { detail }) }
    const write = writes.then(async () => {
      await writeState(fs, { ...identity, ...update })
      const line = describeUpdate(update)
      if (line !== shown) console.log((shown = line))
    })
    writes = write.catch(() => undefined)
    return write
  }
  return {
    report(update: RunnerUpdate) {
      current = update
      return publish()
    },
    async reportProjection(detail?: string) {
      if (projectionError === detail) return
      projectionError = detail
      await publish()
    },
  }
}

function helloFor(
  fs: FileSystemService,
  cliVersion: string,
  repos: Awaited<ReturnType<typeof followRepo>>,
): RunnerOptions['hello'] {
  const probe = createExecutableProbe(fs)
  return {
    protocol: PROTOCOLS,
    cliVersion,
    engines: Object.values(ENGINES)
      .filter(({ command }) => probe(command))
      .map(({ id }) => id),
    repos: [...new Set(repos.map(tracked => tracked.repo))],
    // The hub cannot launch runs on this machine.
    slots: 0,
  }
}

function negotiateWith(connection: Connection) {
  let protocol = 1
  return {
    protocol: () => protocol,
    async post(events: readonly FleetWireEvent[]) {
      const answer = await sendEvents(connection, events)
      if (events.some(event => event.type === 'pair.fleet.v1.runner.hello')) {
        protocol = answer.protocol ?? 1
      }
      return answer.ackedSeq
    },
  }
}

function snapshotWithRecovery(
  watcher: ReturnType<typeof watchProjection>,
  sender: ReturnType<typeof createOutboxSender>,
  protocol: () => number,
  { identity, stop }: { identity: Parameters<typeof runnerEnvelope>[0]; stop: AbortSignal },
) {
  return async () => {
    const version = protocol()
    const snapshotted = await watcher.snapshot(version)
    if (snapshotted || !sender.hasGap() || stop.aborted) return
    const envelope = runnerEnvelope(identity)
    if (version === 1) {
      await sender.recoverV1(envelope)
      return
    }
    await sender
      .outbox()
      .append([{ ...envelope, type: FLEET_V2_RESYNC, data: {} }], Date.parse(envelope.time))
  }
}

function startProjection(
  fs: FileSystemService,
  connection: Connection,
  options: Parameters<typeof watchProjection>[1],
  stop: AbortSignal,
) {
  const logs = startLogRequests(fs, connection, options, stop)
  const close = watchProjection(fs, { ...options, observeLogs: logs.observe })
  return {
    watcher: close,
    async close() {
      await Promise.all([close(), logs.close()])
    },
  }
}

interface StartOptions {
  readonly repo: string
  readonly version: string
  readonly stop: AbortSignal
}

/** Keeps this machine connected to the hub, in the foreground, until `stop`. */
export async function startRunner(fs: FileSystemService, options: StartOptions): Promise<number> {
  const connection = await requireConnection(fs)
  const unlock = await lockMachine(fs)
  try {
    return await runConnected(fs, connection, options)
  } finally {
    await unlock()
  }
}

async function runConnected(
  fs: FileSystemService,
  connection: Connection,
  { repo, version, stop }: StartOptions,
): Promise<number> {
  const { hub, runnerId } = connection
  const repos = await followRepo(fs, repo)
  const bootId = randomUUID()
  const lastAck = savedState(fs, hub, runnerId)?.lastAck
  const resumed = lastAck ? { lastAck } : {}
  const { report, reportProjection } = reportRunner(fs, { hub, runnerId, bootId })
  console.log(`Connecting to ${hub} as ${runnerId}`)
  await report({ status: 'starting', ...resumed })
  const transport = negotiateWith(connection)
  const sender = createOutboxSender(() => openOutbox(fs, { hub, runnerId }), transport.post)
  const hello = helloFor(fs, version, repos)
  const identity = { runnerId, bootId }
  const projection = startProjection(
    fs,
    connection,
    {
      repos,
      identity,
      outbox: sender.outbox,
      protocol: transport.protocol,
      after: lastAck?.seq ?? 0,
      report: reportProjection,
    },
    stop,
  )
  const snapshot = snapshotWithRecovery(projection.watcher, sender, transport.protocol, {
    identity,
    stop,
  })
  const end = await runRunner({
    runnerId,
    bootId,
    hello,
    ...resumed,
    activeRuns: projection.watcher.activeRuns,
    send: sender.send,
    projection: { ...sender, snapshot },
    report,
    stop,
  }).finally(projection.close)
  await report(end)
  return end.status === 'stopped' ? 0 : 1
}
