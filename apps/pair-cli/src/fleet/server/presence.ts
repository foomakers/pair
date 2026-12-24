import type { FleetEvent } from '../protocol'

const STALE_AFTER_MS = 60_000
const OFFLINE_AFTER_MS = 180_000

type Hello = FleetEvent<'pair.fleet.v1.runner.hello'>

export interface Presence extends Partial<Hello['data']> {
  readonly bootId: string
  readonly seq: number
  readonly source: string
  /** Hub clock. */
  readonly lastContact: string
  /** Runner clock. */
  readonly observedAt: string
  readonly bye: boolean
  readonly activeRuns?: number
  readonly reason?: string
}

export function isHello(event: FleetEvent): event is Hello {
  return event.type === 'pair.fleet.v1.runner.hello'
}

/** Both times come from the runner, so replaying an old outbox is not a second live process. */
export function otherBootActive(current: Presence | undefined, hello: Hello): boolean {
  if (current === undefined || current.bye || current.bootId === hello.pairboot) return false
  return Date.parse(hello.time) - Date.parse(current.observedAt) <= OFFLINE_AFTER_MS
}

export function presenceState(
  presence: Presence | undefined,
  now: Date,
): 'online' | 'stale' | 'offline' {
  if (presence === undefined || presence.bye) return 'offline'
  const silence = now.getTime() - Date.parse(presence.lastContact)
  if (silence > OFFLINE_AFTER_MS) return 'offline'
  return silence > STALE_AFTER_MS ? 'stale' : 'online'
}

/** Presence after one event. A boot takes over with its hello; older or foreign events change nothing. */
export function applyPresence(
  current: Presence | undefined,
  event: FleetEvent,
  receivedAt: Date,
): Presence | undefined {
  const seen = {
    bootId: event.pairboot,
    seq: event.pairseq,
    source: event.source,
    lastContact: receivedAt.toISOString(),
    observedAt: event.time,
    bye: event.type === 'pair.fleet.v1.runner.bye',
  }
  const sameBoot = current === undefined || current.bootId === event.pairboot
  if (sameBoot && event.pairseq <= (current?.seq ?? -1)) return current
  if (isHello(event)) {
    return otherBootActive(current, event) ? current : { ...event.data, ...seen }
  }
  if (!sameBoot || !event.type.startsWith('pair.fleet.v1.runner.')) return current
  return { ...current, ...event.data, ...seen }
}
