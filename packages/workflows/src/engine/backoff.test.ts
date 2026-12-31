import { DEFAULT_BACKOFF, retryDelay } from './backoff'

const NOW = Date.parse('2026-12-24T10:00:00Z')
const at = (attempt: number, text = 'no-result', policy = DEFAULT_BACKOFF, random = 0) =>
  retryDelay(text, attempt, policy, { now: NOW, random: () => random })

describe('#918 retry delay', () => {
  it.each([
    [1, 5_000],
    [2, 10_000],
    [3, 20_000],
    [7, 300_000],
    [20, 300_000],
  ])('AC1: attempt %i waits %i ms', (attempt, ms) => expect(at(attempt)).toBe(ms))

  it('AC1: jitter adds up to its fraction, never beyond the cap', () => {
    expect(at(1, 'timeout', DEFAULT_BACKOFF, 1)).toBe(5_500)
    expect(at(7, 'timeout', DEFAULT_BACKOFF, 1)).toBe(300_000)
  })

  it('AC1: applies the project values', () =>
    expect(at(3, 'timeout', { baseMs: 1_000, factor: 3, capMs: 60_000, jitter: 0 })).toBe(9_000))

  it('AC3: a permanent reason does not wait', () => expect(at(1, 'crash agent exited')).toBe(0))

  it.each([
    ['HTTP 429 Retry-After: 30', 30_000],
    [`retry-after: ${new Date(NOW + 60_000).toUTCString()}`, 60_000],
    ['"retry-after":"2"', 5_000],
    ['Retry-After: 301', undefined],
  ])('AC8: %s', (text, ms) => expect(at(1, `crash ${text}`)).toBe(ms))
})
