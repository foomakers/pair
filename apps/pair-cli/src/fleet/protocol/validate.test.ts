import { validateLogRequest } from './index'
import { describe, expect, it } from 'vitest'
import { FLEET_EVENT_TYPES, FLEET_EXAMPLES, validateBatch, validateEvent } from './index'

const hello = FLEET_EXAMPLES['pair.fleet.v1.runner.hello']
const heartbeat = FLEET_EXAMPLES['pair.fleet.v1.runner.heartbeat']
const snapshot = FLEET_EXAMPLES['pair.fleet.v1.run.snapshot']
const telemetry = FLEET_EXAMPLES['pair.fleet.v1.telemetry.row']
const log = FLEET_EXAMPLES['pair.fleet.v1.log.chunk']

const withoutId: Record<string, unknown> = { ...hello }
delete withoutId['id']

describe('validateEvent (#878 T-2, AC1/AC2/AC5)', () => {
  it.each(FLEET_EVENT_TYPES)(
    'accepts the published %s example with its original envelope',
    type => {
      const event = FLEET_EXAMPLES[type]
      expect(validateEvent(event)).toMatchObject({ status: 'accepted', event })
    },
  )

  it.each([
    { field: 'id', event: withoutId },
    { field: 'pairseq', event: { ...hello, pairseq: '1' } },
    { field: 'pairseq', event: { ...hello, pairseq: 1.5 } },
    { field: 'dataschema', event: { ...hello, dataschema: 'example' } },
    { field: 'source', event: { ...hello, source: 'pair-runner/another_runner' } },
    { field: 'pairrepo', event: { ...snapshot, pairrepo: 'https://example.test/owner/name' } },
    { field: 'data.activeRuns', event: { ...heartbeat, data: {} } },
    { field: 'data.slots', event: { ...heartbeat, data: { ...heartbeat.data, slots: 2 } } },
    { field: 'data.protocol.1', event: { ...hello, data: { ...hello.data, protocol: [1, '2'] } } },
    {
      field: 'data.workflow.url',
      event: {
        ...snapshot,
        data: { ...snapshot.data, workflow: { ...snapshot.data.workflow, url: 'local' } },
      },
    },
    {
      field: 'data.tokens.cached.value',
      event: {
        ...telemetry,
        data: {
          ...telemetry.data,
          tokens: { ...telemetry.data.tokens, cached: { source: 'unknown', value: 0 } },
        },
      },
    },
  ])('names $field for invalid $event.type events (%#)', ({ field, event }) => {
    expect(validateEvent(event)).toMatchObject({
      status: 'invalid',
      field,
      type: event['type'],
      message: expect.stringMatching(/\S/),
    })
  })

  it('accepts an RFC 3339 leap-day timestamp with a numeric timezone', () => {
    const event = { ...hello, time: '2024-02-29T15:04:05.120+05:30' }
    expect(validateEvent(event)).toMatchObject({ status: 'accepted', event })
  })

  it.each(['2016-12-31T23:59:60Z', '2017-01-01T05:29:60.125+05:30'])(
    'accepts an actual UTC leap second as %s',
    time => {
      const event = { ...hello, time }
      expect(validateEvent(event)).toMatchObject({ status: 'accepted', event })
    },
  )

  it.each([
    'December 22, 2026 15:04:05 GMT',
    '2026-02-29T15:04:05Z',
    '2026-12-22T15:04:05',
    '2026-12-22T15:04:05+24:00',
    '2025-02-28T23:59:60Z', // #878 regression: no UTC insertion on this date.
    '2016-12-31T22:59:60Z',
  ])('identifies time for invalid RFC 3339 timestamp %s', time => {
    expect(validateEvent({ ...hello, time })).toMatchObject({
      status: 'invalid',
      field: 'time',
      type: hello.type,
    })
  })
})

function heartbeatBatch(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...heartbeat,
    id: `heartbeat-${index}`,
    pairseq: index + 1,
  }))
}

function multibyteLogBatch(bytes: number) {
  const overhead = Buffer.byteLength(JSON.stringify([{ ...log, data: { ...log.data, text: '' } }]))
  const padding = bytes - overhead
  const text = 'é'.repeat(Math.floor(padding / 2)) + 'a'.repeat(padding % 2)
  return JSON.stringify([{ ...log, data: { ...log.data, text } }])
}

describe('validateBatch (#878 T-2, batch rules)', () => {
  it('accepts valid events in order with gaps between sequence numbers', () => {
    const events = [hello, snapshot, log]
    expect(validateBatch(JSON.stringify(events))).toMatchObject({ status: 'accepted', events })
  })

  it('accepts the inclusive limit of 500 events', () => {
    const result = validateBatch(JSON.stringify(heartbeatBatch(500)))
    expect(result).toHaveProperty('status', 'accepted')
    expect(result).toHaveProperty('events.length', 500)
  })

  it('accepts exactly 1,000,000 UTF-8 bytes', () => {
    expect(validateBatch(multibyteLogBatch(1_000_000))).toHaveProperty('status', 'accepted')
  })

  it.each([
    { name: 'malformed JSON after a valid event', body: `[${JSON.stringify(hello)},` },
    { name: 'an object instead of an array', body: JSON.stringify(hello) },
    { name: '501 events', body: JSON.stringify(heartbeatBatch(501)) },
    { name: '1,000,001 UTF-8 bytes', body: multibyteLogBatch(1_000_001) },
  ])('rejects the entire batch for $name', ({ body }) => {
    const result = validateBatch(body)
    expect(result).toMatchObject({
      status: 'invalid',
      field: expect.stringMatching(/\S/),
      message: expect.stringMatching(/\S/),
    })
    expect(result).not.toHaveProperty('events')
  })

  it.each([1, 0])('rejects the entire batch when sequence 1 is followed by %s', pairseq => {
    const result = validateBatch(JSON.stringify([hello, { ...heartbeat, pairseq }]))
    expect(result).toMatchObject({
      status: 'invalid',
      field: 'pairseq',
      type: heartbeat.type,
      index: 1,
    })
    expect(result).not.toHaveProperty('events')
  })

  it('rejects the entire batch with the invalid event diagnostic after a valid event', () => {
    const result = validateBatch(JSON.stringify([hello, { ...heartbeat, data: {} }]))
    expect(result).toMatchObject({
      status: 'invalid',
      field: 'data.activeRuns',
      type: heartbeat.type,
      index: 1,
    })
    expect(result).not.toHaveProperty('events')
  })
})

const unknownV1 = {
  ...heartbeat,
  id: 'unknown-v1',
  type: 'pair.fleet.v1.runner.metrics',
  data: ['arbitrary payload'],
}
const futureV2 = {
  ...heartbeat,
  id: 'future-v2',
  type: 'pair.fleet.v2.runner.heartbeat',
  pairseq: 5,
  data: null,
}

describe('validateEvent (#878 T-3, AC4)', () => {
  it.each([unknownV1, futureV2])('discards $type and returns only its metadata', event => {
    expect(validateEvent(event)).toEqual({
      status: 'discarded',
      type: event.type,
      pairrunner: event.pairrunner,
      pairseq: event.pairseq,
    })
  })

  it('rejects an unknown type with malformed envelope metadata', () => {
    expect(validateEvent({ ...unknownV1, pairseq: '2' })).toMatchObject({
      status: 'invalid',
      field: 'pairseq',
      type: unknownV1.type,
    })
  })
})

describe('validateBatch (#878 T-3, AC4)', () => {
  it('counts discarded events by type and carries their sequences in batch order', () => {
    const repeatedV1 = { ...unknownV1, id: 'unknown-v1-again', pairseq: 7 }
    const batch = [hello, unknownV1, snapshot, futureV2, repeatedV1]

    expect(validateBatch(JSON.stringify(batch))).toEqual({
      status: 'accepted',
      events: [hello, snapshot],
      discardedByType: { [unknownV1.type]: 2, [futureV2.type]: 1 },
      discardedSeqs: [2, 5, 7],
    })
  })

  it.each([
    { earlier: 'accepted', first: heartbeat, second: unknownV1 },
    { earlier: 'discarded', first: unknownV1, second: heartbeat },
  ])('rejects a repeated sequence when the earlier event is $earlier', ({ first, second }) => {
    const result = validateBatch(JSON.stringify([hello, first, second]))
    expect(result).toMatchObject({
      status: 'invalid',
      field: 'pairseq',
      type: second.type,
      index: 2,
    })
    expect(result).not.toHaveProperty('events')
    expect(result).not.toHaveProperty('discardedByType')
    expect(result).not.toHaveProperty('discardedSeqs')
  })
})

const request = {
  type: 'log.request',
  id: 'request-1',
  repo: 'owner/repo',
  runId: 'delivery-886',
  instanceId: 'instance-1',
  step: 'implement',
  attempt: 1,
  round: 2,
}

describe('Fleet log request protocol', () => {
  it('accepts coordinates for exactly one execution', () => {
    expect(validateLogRequest(request)).toEqual(request)
  })

  it.each([
    { type: 'exec' },
    { path: '/tmp/foreign.jsonl' },
    { sessionId: 'foreign-session' },
    { repo: '../repo' },
    { runId: '' },
    { attempt: 0 },
    { round: 1.5 },
  ])('rejects unsupported or invalid inputs %j', change => {
    expect(validateLogRequest({ ...request, ...change })).toBeUndefined()
  })
})
