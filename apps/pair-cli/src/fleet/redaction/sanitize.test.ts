import { describe, expect, it, vi } from 'vitest'
import { FLEET_EXAMPLES } from '../protocol/examples'
import { sanitize } from './sanitize'

const fakeToken = 'ghp_Example123'
const redactedToken = '[REDACTED:github-token]'

// #879 AC5
describe('sanitize', () => {
  it.each(Object.values(FLEET_EXAMPLES))('preserves the approved $type example', event => {
    expect(sanitize(event)).toStrictEqual({ status: 'accepted', event })
  })

  it('removes extra envelope and payload fields before outbox identity is assigned', () => {
    const { id, pairseq, ...event } = FLEET_EXAMPLES['pair.fleet.v1.runner.heartbeat']
    const input = { ...event, extra: id, data: { ...event.data, extra: pairseq } }

    expect(sanitize(input)).toStrictEqual({ status: 'accepted', event })
  })

  it('redacts snapshot step reason and summary and removes extra step fields', () => {
    const event = FLEET_EXAMPLES['pair.fleet.v1.run.snapshot']
    const [step] = event.data.steps
    const input = {
      ...event,
      data: {
        ...event.data,
        steps: [{ ...step, reason: `Failed with ${fakeToken}`, summary: 'Run demo-123', extra: 1 }],
      },
    }

    // This case verifies redaction; the timeout is exercised independently below.
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    const result = sanitize(input, [{ name: 'project-id', regex: /demo-\d+/g }])
    clock.mockRestore()
    expect(result).toStrictEqual({
      status: 'accepted',
      event: {
        ...event,
        data: {
          ...event.data,
          steps: [
            {
              ...step,
              reason: `Failed with ${redactedToken}`,
              summary: 'Run [REDACTED:project-id]',
            },
          ],
        },
      },
    })
  })

  it('redacts a step telemetry reason and strips the run telemetry steps field', () => {
    const event = FLEET_EXAMPLES['pair.fleet.v1.telemetry.row']
    const input = { ...event, data: { ...event.data, steps: 2, reason: fakeToken } }

    expect(sanitize(input)).toStrictEqual({
      status: 'accepted',
      event: { ...event, data: { ...event.data, reason: redactedToken } },
    })
  })

  it('redacts fault detail and a private key spanning stderrTail lines', () => {
    const event = FLEET_EXAMPLES['pair.fleet.v1.step.fault']
    const pemType = 'PRIVATE KEY'
    const input = {
      ...event,
      data: {
        ...event.data,
        fault: {
          ...event.data.fault,
          detail: `Process stopped with ${fakeToken}`,
          stderrTail: [
            'Process started.',
            `-----BEGIN ${pemType}-----`,
            'fake-key-material',
            `-----END ${pemType}-----`,
            'Process stopped.',
          ],
        },
      },
    }

    expect(sanitize(input)).toStrictEqual({
      status: 'accepted',
      event: {
        ...event,
        data: {
          ...event.data,
          fault: {
            ...event.data.fault,
            detail: `Process stopped with ${redactedToken}`,
            stderrTail: ['Process started.', '[REDACTED:private-key]', 'Process stopped.'],
          },
        },
      },
    })
  })

  // #879 invalid UTF-8 edge case
  it.each([
    ['text', `Review log ${fakeToken}\n`, `Review log ${redactedToken}\n`],
    [
      'bytes',
      Buffer.concat([Buffer.from([0xff]), Buffer.from(` ${fakeToken}`)]),
      `\ufffd ${redactedToken}`,
    ],
  ])('redacts a log chunk with %s', (_form, text, expected) => {
    const event = FLEET_EXAMPLES['pair.fleet.v1.log.chunk']
    const input = { ...event, data: { ...event.data, text } }

    expect(sanitize(input)).toStrictEqual({
      status: 'accepted',
      event: { ...event, data: { ...event.data, text: expected } },
    })
  })

  const log = FLEET_EXAMPLES['pair.fleet.v1.log.chunk']

  it.each([
    ['unknown event type', { ...log, type: 'pair.fleet.v1.log.unknown' }],
    ['malformed log chunk', { ...log, data: { ...log.data, text: { raw: fakeToken } } }],
  ])('discards an %s', (_description, input) => {
    expect(sanitize(input)).toStrictEqual({ status: 'discarded', discarded: 1 })
  })

  // #879 fail-closed edge case
  it('counts one discard and returns no event when redaction throws', () => {
    class ThrowingPattern extends RegExp {
      override exec(): never {
        throw new Error(fakeToken)
      }
    }

    const input = { ...log, data: { ...log.data, text: fakeToken } }
    const patterns = [{ name: 'project-id', regex: new ThrowingPattern('demo', 'g') }]

    expect(sanitize(input, patterns)).toStrictEqual({ status: 'discarded', discarded: 1 })
  })

  // #879 fail-closed system errors / R909-02
  it('interrupts project matching over budget and counts one discard', () => {
    let finished = false
    class SlowPattern extends RegExp {
      override exec(): null {
        let now = performance.now()
        const finishAt = now + 75
        while (now < finishAt) now = performance.now()
        finished = true
        return null
      }
    }

    const patterns = [{ name: 'project-id', regex: new SlowPattern('demo', 'g') }]

    expect(sanitize(log, patterns)).toStrictEqual({ status: 'discarded', discarded: 1 })
    expect(finished).toBe(false)
  })
})
