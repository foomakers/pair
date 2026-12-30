import { randomUUID } from 'crypto'
import { HubRefusal } from '../connection'
import type { FleetEvent } from '../protocol'

const HEARTBEAT_MS = 20_000
const OUTBOX_POLL_MS = 1_000
const FIRST_RETRY_MS = 1_000
const MAX_RETRY_MS = 60_000

export const PROTOCOLS = [1]

export interface RunnerUpdate {
  readonly status: 'starting' | 'online' | 'degraded' | 'stopped' | 'rejected' | 'revoked'
  readonly detail?: string
  readonly lastAck?: { readonly seq: number; readonly at: string }
}

export interface RunnerOptions {
  readonly runnerId: string
  readonly bootId: string
  readonly hello: FleetEvent<'pair.fleet.v1.runner.hello'>['data']
  /** Last acknowledgement of the previous process of this runner on the same hub. */
  readonly lastAck?: NonNullable<RunnerUpdate['lastAck']>
  readonly activeRuns: () => number
  /** Delivers a batch and returns the hub cursor. `HubRefusal` ends the process, other errors retry. */
  readonly send: (events: readonly FleetEvent[]) => Promise<number>
  readonly projection?: {
    readonly hasPending: () => boolean
    readonly flush: () => Promise<number>
  }
  readonly report: (update: RunnerUpdate) => Promise<void>
  readonly stop: AbortSignal
}

function pause(ms: number, stop: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      stop.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    stop.addEventListener('abort', done)
    if (stop.aborted) done()
  })
}

function refused({ reason, supported }: HubRefusal): RunnerUpdate {
  switch (reason) {
    case 'unauthorized':
      return {
        status: 'revoked',
        detail:
          'the hub revoked the credential of this machine. Run `pair-cli fleet leave`, then `pair-cli fleet connect`',
      }
    case 'boot-active':
      return {
        status: 'rejected',
        detail:
          'another Fleet process of this runner is active on the hub. Stop it, or after a crash wait 3 minutes, then start again',
      }
    case 'unsupported-protocol':
      return {
        status: 'rejected',
        detail: `the hub supports Fleet protocol ${supported.join(', ')} and this pair-cli ${PROTOCOLS.join(', ')}. Update pair-cli`,
      }
    default:
      return { status: 'rejected', detail: `the hub refused the event: ${reason}` }
  }
}

type RunnerEventName = 'hello' | 'heartbeat' | 'bye'

const eventsOf =
  ({ runnerId, bootId }: RunnerOptions) =>
  (name: RunnerEventName, pairseq: number, data: object) =>
    ({
      specversion: '1.0',
      id: randomUUID(),
      source: `pair-runner/${runnerId}`,
      type: `pair.fleet.v1.runner.${name}`,
      time: new Date().toISOString(),
      subject: runnerId,
      pairseq,
      pairrunner: runnerId,
      pairboot: bootId,
      pairrepo: '',
      pairrun: '',
      pairinstance: '',
      data,
    }) as FleetEvent

/** Sends the same events until the hub answers with its cursor; undefined when stopped first. */
async function deliver(
  { report, stop }: RunnerOptions,
  send: () => Promise<number>,
  failing: 'starting' | 'degraded',
): Promise<number | undefined> {
  for (let delay = FIRST_RETRY_MS; ; delay = Math.min(delay * 2, MAX_RETRY_MS)) {
    try {
      return await send()
    } catch (error) {
      if (error instanceof HubRefusal) throw error
      await report({ status: failing, detail: (error as Error).message })
    }
    await pause(delay, stop)
    if (stop.aborted) return undefined
  }
}

const online = (seq: number): RunnerUpdate => ({
  status: 'online',
  lastAck: { seq, at: new Date().toISOString() },
})

/** Drain projection batches between heartbeats, using the same delivery and backoff loop. */
async function waitForHeartbeat(options: RunnerOptions, cursor: number, seq: number) {
  const { projection, report, stop } = options
  if (!projection) {
    await pause(HEARTBEAT_MS, stop)
    return { cursor, seq, restored: false }
  }
  const deadline = Date.now() + HEARTBEAT_MS
  while (!stop.aborted && Date.now() < deadline) {
    await pause(Math.min(OUTBOX_POLL_MS, deadline - Date.now()), stop)
    if (stop.aborted || !projection.hasPending()) continue
    const ack = await deliver(options, projection.flush, 'degraded')
    if (ack === undefined) break
    seq = Math.max(seq, ack)
    await report(online(seq))
    if (ack < cursor) return { cursor: ack, seq, restored: true }
    cursor = ack
  }
  return { cursor, seq, restored: false }
}

/** Returns what to send at stop: nothing when the hub never saw this boot. */
async function stayOnline(options: RunnerOptions): Promise<readonly FleetEvent[]> {
  const { report, send, stop } = options
  const event = eventsOf(options)
  // An empty batch reads the cursor.
  let cursor = await deliver(options, () => send([]), 'starting')
  if (cursor === undefined) return []
  // A restored hub can be behind the last acknowledgement, and ignores a hello it takes for old.
  let next = event('hello', Math.max(cursor, options.lastAck?.seq ?? 0) + 1, options.hello)
  for (let failing: 'starting' | 'degraded' = 'starting'; ; failing = 'degraded') {
    const acked = await deliver(options, () => send([next]), failing)
    if (acked === undefined) return [next, event('bye', next.pairseq + 1, {})]
    // A hub restored from a backup acknowledges less than it was sent: never reuse a sequence.
    let seq = Math.max(acked, next.pairseq)
    await report(online(seq))
    // Only a restore moves the cursor back, and the hub may have lost the hello: repeat it at once.
    let restored = acked < cursor
    cursor = acked
    if (!restored) ({ cursor, seq, restored } = await waitForHeartbeat(options, cursor, seq))
    if (stop.aborted) return [event('bye', seq + 1, {})]
    next = restored
      ? event('hello', seq + 1, options.hello)
      : event('heartbeat', seq + 1, { activeRuns: options.activeRuns() })
  }
}

/** Runs until `stop` or a refusal and returns the final state. An unreachable hub never ends it. */
export async function runRunner(options: RunnerOptions): Promise<RunnerUpdate> {
  // Every update keeps the last acknowledgement, so `fleet status` and the next start never lose it.
  let lastAck = options.lastAck
  const withAck = (update: RunnerUpdate): RunnerUpdate => {
    lastAck = update.lastAck ?? lastAck
    return lastAck ? { ...update, lastAck } : update
  }
  let last: readonly FleetEvent[]
  try {
    last = await stayOnline({ ...options, report: update => options.report(withAck(update)) })
  } catch (error) {
    if (error instanceof HubRefusal) return withAck(refused(error))
    throw error
  }
  try {
    if (last.length === 0) return withAck({ status: 'stopped' })
    const seq = Math.max(await options.send(last), last.at(-1)!.pairseq)
    return withAck({ status: 'stopped', lastAck: { seq, at: new Date().toISOString() } })
  } catch (error) {
    return withAck({
      status: 'stopped',
      detail: `the hub did not confirm the stop and will show this machine offline within 3 minutes: ${(error as Error).message}`,
    })
  }
}
