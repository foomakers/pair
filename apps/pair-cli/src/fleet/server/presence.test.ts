import { describe, expect, it } from 'vitest'
import { FLEET_EXAMPLES } from '../protocol'
import type { FleetEvent } from '../protocol/types'
import { applyPresence, presenceState } from './presence'

const T0 = new Date('2026-12-22T15:00:00.000Z')
const plus = (ms: number) => new Date(T0.getTime() + ms)
const ev = (name: 'runner.hello' | 'runner.heartbeat' | 'runner.bye', seq: number, over = {}) =>
  ({ ...FLEET_EXAMPLES[`pair.fleet.v1.${name}`], pairseq: seq, ...over }) as unknown as FleetEvent
const hello = applyPresence(undefined, ev('runner.hello', 1), T0)

// #882 AC5: presence from the hub clock (ADR-046 Presence)
describe('presenceState', () => {
  it.each([
    [60_000, 'online'],
    [60_001, 'stale'],
    [180_000, 'stale'],
    [180_001, 'offline'],
  ])('%i ms after the last contact → %s', (ms, state) => {
    expect(presenceState(hello, plus(ms))).toBe(state)
  })

  it('is offline right after bye', () => {
    const bye = applyPresence(hello, ev('runner.bye', 2), plus(1_000))
    expect(presenceState(bye, plus(1_000))).toBe('offline')
  })

  it('is offline for a runner never seen', () => {
    expect(presenceState(undefined, T0)).toBe('offline')
  })
})

describe('applyPresence', () => {
  it('an older heartbeat after bye does not bring the runner back', () => {
    const bye = applyPresence(hello, ev('runner.bye', 3), plus(1_000))
    const next = applyPresence(bye, ev('runner.heartbeat', 2), plus(2_000))
    expect(presenceState(next, plus(2_000))).toBe('offline')
  })

  it('an older hello of another boot does not take over', () => {
    const late = ev('runner.hello', 0, { pairboot: 'boot_other', time: plus(-1_000).toISOString() })
    expect(applyPresence(hello, late, plus(200_000))).toEqual(hello)
  })

  it('a heartbeat from another boot changes nothing', () => {
    expect(
      applyPresence(hello, ev('runner.heartbeat', 9, { pairboot: 'boot_other' }), plus(5_000)),
    ).toEqual(hello)
  })
})
