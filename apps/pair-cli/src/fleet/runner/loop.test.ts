import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetEvent } from '../protocol'
import { HubRefusal } from '../connection'
import { runRunner, type RunnerUpdate } from './loop'

const START = Date.parse('2026-12-24T10:00:00Z')
const hello = { protocol: [1], cliVersion: '0.5.2', engines: ['claude'], repos: [], slots: 0 }

beforeEach(() => void vi.useFakeTimers({ now: START }))
afterEach(() => void vi.useRealTimers())

/** A runner against a hub double that acknowledges everything unless `answer` throws. */
function start({
  ackedSeq = 0,
  lastAck = undefined as RunnerUpdate['lastAck'],
  answer = (_: number): void => undefined,
  ack = (events: readonly FleetEvent[]) => events.at(-1)?.pairseq ?? ackedSeq,
} = {}) {
  const requests: { at: number; events: readonly FleetEvent[] }[] = []
  const updates: RunnerUpdate[] = []
  const stop = new AbortController()
  let activeRuns = 0
  const end = runRunner({
    runnerId: 'rnr_1',
    bootId: 'boot_1',
    hello,
    ...(lastAck && { lastAck }),
    activeRuns: () => activeRuns++,
    send: async events => {
      requests.push({ at: (Date.now() - START) / 1000, events })
      answer(requests.length)
      return ack(events)
    },
    report: async update => void updates.push(update),
    stop: stop.signal,
  })
  return { requests, updates, stop: () => stop.abort(), end }
}
const names = (events: readonly FleetEvent[]) =>
  events.map(({ type, pairseq }) => `${type.replace('pair.fleet.v1.runner.', '')} ${pairseq}`)
const offline = () => {
  throw new Error('Cannot reach the Fleet hub')
}

describe('runRunner', () => {
  // #884 AC1, AC3
  it('continues the hub sequence with hello, then a heartbeat with activeRuns every 20 s', async () => {
    const { requests, updates } = start({ ackedSeq: 7 })
    await vi.advanceTimersByTimeAsync(40_000)

    expect(requests.map(({ at, events }) => [at, names(events)])).toEqual([
      [0, []],
      [0, ['hello 8']],
      [20, ['heartbeat 9']],
      [40, ['heartbeat 10']],
    ])
    expect(requests[1]!.events[0]).toMatchObject({
      source: 'pair-runner/rnr_1',
      pairrunner: 'rnr_1',
      pairboot: 'boot_1',
      time: '2026-12-24T10:00:00.000Z',
      data: hello,
    })
    expect(requests.slice(2).map(({ events }) => events[0]!.data)).toEqual([
      { activeRuns: 0 },
      { activeRuns: 1 },
    ])
    expect(updates.at(-1)).toEqual({
      status: 'online',
      lastAck: { seq: 10, at: '2026-12-24T10:00:40.000Z' },
    })
  })

  // Business rule: the process stays up and retries with a backoff of at most 60 s.
  it('retries the same heartbeat after 1, 2, 4… up to 60 s and recovers', async () => {
    const { requests, updates } = start({
      answer: request => void (request >= 3 && request <= 11 && offline()),
    })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(updates.at(-1)).toMatchObject({
      status: 'degraded',
      lastAck: { seq: 1 },
      detail: expect.stringMatching(/Cannot reach/),
    })
    await vi.advanceTimersByTimeAsync(63_000 + 180_000)

    const retries = requests.slice(2, 12)
    expect(retries.map(({ at }) => at)).toEqual([20, 21, 23, 27, 35, 51, 83, 143, 203, 263])
    expect(new Set(retries.map(({ events }) => events[0]!.id)).size).toBe(1)
    expect(updates.at(-1)).toMatchObject({ status: 'online', lastAck: { seq: 2 } })
  })

  // Protocol: `pairseq` increases per runner.
  it('never reuses a sequence when the hub cursor falls behind, as after a restored backup', async () => {
    const { requests } = start({ ackedSeq: 7, ack: () => 7 })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(requests.flatMap(({ events }) => names(events))).toEqual(['hello 8', 'heartbeat 9'])
  })

  // #884 F-4: a hub restored to before the hello ignores the heartbeats of a boot it does not know.
  it('says hello again, once, when the hub is restored while the process runs', async () => {
    const restoredFrom3 = (events: readonly FleetEvent[]) => {
      const seq = events.at(-1)?.pairseq ?? 0
      return seq < 3 ? seq : 0
    }
    const { requests } = start({ ack: restoredFrom3 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(requests.flatMap(({ events }) => names(events))).toEqual([
      'hello 1',
      'heartbeat 2',
      'heartbeat 3',
      'hello 4',
      'heartbeat 5',
    ])
  })

  // #884 F-1: the hub ignores a hello at or below the last sequence it saw.
  it.each([
    { hub: 'behind it, as after a restored backup', ackedSeq: 1, hello: 'hello 7' },
    { hub: 'ahead of it', ackedSeq: 9, hello: 'hello 10' },
  ])('continues after the last acknowledged sequence with the hub $hub', async options => {
    const { requests } = start({ ...options, lastAck: { seq: 6, at: '2026-12-24T09:00:00.000Z' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(requests.flatMap(({ events }) => names(events))).toEqual([options.hello])
  })

  // #884 F-1: otherwise a start while the hub is down would lose the sequence for the next one.
  it('keeps the previous acknowledgement when stopped before the hub answers', async () => {
    const lastAck = { seq: 6, at: '2026-12-24T09:00:00.000Z' }
    const { updates, stop, end } = start({ lastAck, answer: offline })
    await vi.advanceTimersByTimeAsync(500)
    stop()
    expect(updates.at(-1)).toMatchObject({ status: 'starting', lastAck })
    expect(await end).toEqual({ status: 'stopped', lastAck })
  })

  it('stays in `starting` while the hub has never answered', async () => {
    const { updates } = start({ answer: offline })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(updates.at(-1)).toMatchObject({
      status: 'starting',
      detail: expect.stringMatching(/Cannot reach/),
    })
  })

  it.each<{ on: string; request: number; refusal: HubRefusal; status: string; detail: RegExp }>([
    {
      on: 'a revoked credential',
      request: 1,
      refusal: new HubRefusal('unauthorized'),
      status: 'revoked',
      detail: /fleet connect/,
    },
    {
      on: 'another active process',
      request: 2,
      refusal: new HubRefusal('boot-active'),
      status: 'rejected',
      detail: /another.*process/i,
    },
    {
      on: 'no common protocol',
      request: 2,
      refusal: new HubRefusal('unsupported-protocol', [2, 3]),
      status: 'rejected',
      detail: /2, 3.*update pair-cli/i,
    },
    {
      on: 'a credential revoked later',
      request: 3,
      refusal: new HubRefusal('unauthorized'),
      status: 'revoked',
      detail: /fleet connect/,
    },
  ])('ends on $on', async ({ request, refusal, status, detail }) => {
    const { requests, end } = start({
      answer: current => {
        if (current === request) throw refusal
      },
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await end).toMatchObject({ status, detail: expect.stringMatching(detail) })
    expect(requests).toHaveLength(request)
  })

  // AC4
  it('says bye on stop without waiting for the next heartbeat', async () => {
    const { requests, stop, end } = start()
    await vi.advanceTimersByTimeAsync(5_000)
    stop()
    expect(await end).toEqual({
      status: 'stopped',
      lastAck: { seq: 2, at: '2026-12-24T10:00:05.000Z' },
    })
    expect(names(requests.at(-1)!.events)).toEqual(['bye 2'])
  })

  it('stops after one attempt when the hub is down, resending the unacknowledged event', async () => {
    const { requests, stop, end } = start({ answer: request => void (request >= 3 && offline()) })
    await vi.advanceTimersByTimeAsync(20_000)
    stop()
    expect(await end).toMatchObject({
      status: 'stopped',
      detail: expect.stringMatching(/not confirm/),
    })
    expect(requests).toHaveLength(4)
    expect(names(requests.at(-1)!.events)).toEqual(['heartbeat 2', 'bye 3'])
  })

  it('stops without bye when hello was never sent', async () => {
    const { requests, stop, end } = start({ answer: offline })
    await vi.advanceTimersByTimeAsync(500)
    stop()
    expect(await end).toEqual({ status: 'stopped' })
    expect(requests).toHaveLength(1)
  })
})
