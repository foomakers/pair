import { InMemoryFileSystemService } from '@pair/content-ops'
import { describe, expect, it } from 'vitest'
import { FLEET_EXAMPLES } from '../protocol'
import { openOutbox } from './outbox'

const telemetry = FLEET_EXAMPLES['pair.fleet.v1.telemetry.row']
const started = FLEET_EXAMPLES['pair.fleet.v1.run.started']
const now = Date.parse(started.time)
const context = { hub: 'https://fleet.example', runnerId: started.pairrunner }

function fixture(limits?: { maxBytes?: number; maxAgeMs?: number }) {
  const fs = new InMemoryFileSystemService({}, '/repo', '/repo')
  return () => openOutbox(fs, context, limits)
}

describe('#885 T-2 Fleet outbox', () => {
  // AC4: after ten minutes offline and a restart, replay starts after the durable acknowledgement.
  it('preserves unacknowledged identities and sequence across process restarts', async () => {
    const reopen = fixture()
    const initial = reopen()
    await initial.append([started, telemetry], now)
    const events = initial.batch(0)
    expect(events.map(event => event.pairseq)).toEqual([1, 2])
    await initial.acknowledge(1)

    const resumed = reopen()
    await resumed.append([started], now + 600_000)

    expect(resumed.ackedSeq).toBe(1)
    expect(resumed.batch(resumed.ackedSeq)[0]).toEqual(events[1])
    expect(resumed.batch(resumed.ackedSeq)[1]?.pairseq).toBe(3)
    expect(resumed.batch(resumed.ackedSeq)[1]?.id).not.toBe(events[0]?.id)
  })

  // AC5: expire telemetry and preserve state from the same period.
  it('drops expired telemetry and preserves the gap across a restart', async () => {
    const reopen = fixture()
    const outbox = reopen()
    await outbox.append([telemetry, started], now)
    await outbox.append([started], now + 7 * 24 * 60 * 60 * 1000 + 1)

    expect(
      reopen()
        .batch(0)
        .map(event => event.pairseq),
    ).toEqual([2, 3])
    expect(reopen().droppedThrough).toBe(1)
  })

  // AC5: drop the oldest telemetry before dropping newer telemetry or state.
  it('evicts the oldest telemetry under size pressure', async () => {
    const reopen = fixture({ maxBytes: 1_500 })
    const outbox = reopen()
    await outbox.append([started, telemetry, telemetry], now)
    await outbox.append([started], now)

    expect(
      reopen()
        .batch(0)
        .map(event => event.pairseq),
    ).toEqual([1, 3, 4])
    expect(reopen().droppedThrough).toBe(2)
  })
})
