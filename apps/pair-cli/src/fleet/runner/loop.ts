import { randomUUID } from 'crypto'
import { HubRefusal } from '../connection'
import { FLEET_PROTOCOLS, type FleetEvent } from '../protocol'

const HEARTBEAT_MS = 20_000
const OUTBOX_POLL_MS = 1_000
const FIRST_RETRY_MS = 1_000
const MAX_RETRY_MS = 60_000

export const PROTOCOLS = FLEET_PROTOCOLS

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
    readonly hasGap: () => boolean
    readonly flush: () => Promise<number>
    readonly snapshot: () => Promise<void>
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

export const runnerEnvelope = ({ runnerId, bootId }: Pick<RunnerOptions, 'runnerId' | 'bootId'>) =>
  ({
    specversion: '1.0',
    source: `pair-runner/${runnerId}`,
    time: new Date().toISOString(),
    subject: runnerId,
    pairrunner: runnerId,
    pairboot: bootId,
    pairrepo: '',
    pairrun: '',
    pairinstance: '',
  }) as const

const eventsOf =
  (identity: Pick<RunnerOptions, 'runnerId' | 'bootId'>) =>
  (name: RunnerEventName, pairseq: number, data: object) =>
    ({
      ...runnerEnvelope(identity),
      id: randomUUID(),
      type: `pair.fleet.v1.runner.${name}`,
      pairseq,
      data,
    }) as FleetEvent

/** Retry the same delivery, marking when it succeeds after a connection failure. */
async function deliver(
  { report, stop }: RunnerOptions,
  send: () => Promise<number>,
  failing: 'starting' | 'degraded',
) {
  let reconnected = false
  for (let delay = FIRST_RETRY_MS; ; delay = Math.min(delay * 2, MAX_RETRY_MS)) {
    try {
      return { ack: await send(), reconnected }
    } catch (error) {
      if (error instanceof HubRefusal) throw error
      reconnected = true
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

interface Contact {
  readonly cursor: number
  readonly seq: number
  readonly reconnect: boolean
}

interface Delivery {
  readonly ack: number
  readonly reconnected: boolean
}

async function reportContact(
  { report }: RunnerOptions,
  previous: Contact,
  ack: number,
  reconnected: boolean,
): Promise<Contact> {
  const seq = Math.max(previous.seq, ack)
  await report(online(seq))
  return { cursor: ack, seq, reconnect: ack < previous.cursor || reconnected }
}

function deliverSnapshots(
  options: RunnerOptions,
  projection: NonNullable<RunnerOptions['projection']>,
) {
  let queued = false
  return deliver(
    options,
    async () => {
      if (!queued) {
        await projection.snapshot()
        queued = true
      }
      return projection.flush()
    },
    'degraded',
  )
}

async function refreshOnConnect(options: RunnerOptions, contact: Contact): Promise<Contact> {
  const { projection, stop } = options
  if (contact.reconnect || !projection || stop.aborted) return contact
  const delivery = await deliverSnapshots(options, projection)
  return delivery === undefined
    ? contact
    : reportContact(options, contact, delivery.ack, delivery.reconnected)
}

async function controlDelivered(
  options: RunnerOptions,
  contact: Contact,
  event: FleetEvent,
  { ack, reconnected }: Delivery,
): Promise<Contact> {
  const hello = event.type === 'pair.fleet.v1.runner.hello'
  // A hub restored from a backup acknowledges less than it was sent: never reuse a sequence.
  const updated = await reportContact(
    options,
    { ...contact, seq: event.pairseq },
    ack,
    options.projection !== undefined && reconnected && !hello,
  )
  return hello ? refreshOnConnect(options, updated) : updated
}

/** Drain projection batches between heartbeats, using the same delivery and backoff loop. */
async function waitForHeartbeat(options: RunnerOptions, contact: Contact): Promise<Contact> {
  const { projection, stop } = options
  if (!projection) {
    await pause(HEARTBEAT_MS, stop)
    return contact
  }
  const deadline = Date.now() + HEARTBEAT_MS
  while (Date.now() < deadline) {
    if (stop.aborted) break
    await pause(Math.min(OUTBOX_POLL_MS, deadline - Date.now()), stop)
    if (stop.aborted) break
    const gap = projection.hasGap()
    if (!gap && !projection.hasPending()) continue
    const delivery = gap
      ? await deliverSnapshots(options, projection)
      : await deliver(options, projection.flush, 'degraded')
    if (delivery === undefined) break
    contact = await reportContact(options, contact, delivery.ack, delivery.reconnected)
    if (contact.reconnect) break
  }
  return contact
}

/** Returns what to send at stop: nothing when the hub never saw this boot. */
async function stayOnline(options: RunnerOptions): Promise<readonly FleetEvent[]> {
  const { send, stop } = options
  const event = eventsOf(options)
  // An empty batch reads the cursor.
  const probe = await deliver(options, () => send([]), 'starting')
  if (probe === undefined) return []
  let contact: Contact = { cursor: probe.ack, seq: probe.ack, reconnect: false }
  // A restored hub can be behind the last acknowledgement, and ignores a hello it takes for old.
  let next = event('hello', Math.max(contact.cursor, options.lastAck?.seq ?? 0) + 1, options.hello)
  for (let failing: 'starting' | 'degraded' = 'starting'; ; failing = 'degraded') {
    const delivery = await deliver(options, () => send([next]), failing)
    if (delivery === undefined) return [next, event('bye', next.pairseq + 1, {})]
    contact = await controlDelivered(options, contact, next, delivery)
    if (!contact.reconnect) contact = await waitForHeartbeat(options, contact)
    const { reconnect, seq } = contact
    if (stop.aborted) return [event('bye', seq + 1, {})]
    next = reconnect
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
