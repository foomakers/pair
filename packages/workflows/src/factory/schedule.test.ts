import { describe, expect, it } from 'vitest'
import * as workflows from '..'

const time = Date.parse
const noon = time('2026-12-29T12:00Z')
const minute = 60_000
const schedule = { cron: '0 12 * * *', timezone: 'UTC' }

describe('factory schedule decisions (#928 AC1–AC3, AC5)', () => {
  const cases = [
    ['exactly due', noon, undefined, 'free', {}, { kind: 'start', scheduledAt: noon }],
    [
      'manual start before occurrence',
      noon,
      noon - minute,
      'free',
      {},
      { kind: 'start', scheduledAt: noon },
    ],
    [
      'manual start after occurrence',
      noon + minute,
      noon + minute,
      'free',
      {},
      { kind: 'skip', reason: 'not due' },
    ],
    ['clock set back', noon, noon + minute, 'free', {}, { kind: 'skip', reason: 'not due' }],
    [
      'frequency',
      noon,
      noon - minute,
      'free',
      { frequencyMinutes: 5 },
      { kind: 'skip', reason: 'too soon' },
    ],
    ['active holder', noon, undefined, 'running', {}, { kind: 'skip', reason: 'already running' }],
    ['unknown holder', noon, undefined, 'locked', {}, { kind: 'skip', reason: 'locked' }],
    [
      'late within delay',
      noon + 60 * minute,
      undefined,
      'free',
      {},
      { kind: 'start', scheduledAt: noon },
    ],
    [
      'late past delay',
      noon + 61 * minute,
      undefined,
      'free',
      {},
      { kind: 'skip', reason: 'missed' },
    ],
    [
      'missed while locked',
      noon + 61 * minute,
      undefined,
      'locked',
      {},
      { kind: 'skip', reason: 'missed' },
    ],
    [
      'running above frequency',
      noon,
      noon - minute,
      'running',
      { frequencyMinutes: 5 },
      { kind: 'skip', reason: 'already running' },
    ],
    [
      'custom delay',
      noon + 21 * minute,
      undefined,
      'free',
      { 'max-delay-minutes': 20 },
      { kind: 'skip', reason: 'missed' },
    ],
    [
      'multiple missed starts',
      noon + minute,
      noon - 3 * 24 * 60 * minute,
      'free',
      {},
      { kind: 'start', scheduledAt: noon },
    ],
  ] as const

  it.each(
    cases.map(([name, now, lastStartedAt, lock, overrides, expected]) => ({
      name,
      now,
      lastStartedAt,
      lock,
      overrides,
      expected,
    })),
  )('$name', ({ now, lastStartedAt, lock, overrides, expected }) => {
    expect(
      workflows.factoryScheduleDecision(
        { ...schedule, ...overrides },
        { now, lastStartedAt, lock },
      ),
    ).toMatchObject({ ...expected, nextAt: noon + 24 * 60 * minute })
  })

  it('closes the window at the scheduled time plus duration even across midnight', () => {
    const scheduledAt = time('2026-12-29T23:50Z')
    expect(
      workflows.factoryScheduleDecision(
        { ...schedule, cron: '50 23 * * *', durationMinutes: 20 },
        {
          now: time('2026-12-30T00:03Z'),
          lock: 'free',
        },
      ),
    ).toMatchObject({ kind: 'start', scheduledAt, stopAt: time('2026-12-30T00:10Z') })
  })

  it('uses local time and leaves the stop time absent when unlimited', () => {
    const localNoon = new Date(2026, 11, 29, 12).getTime()
    expect(
      workflows.factoryScheduleDecision({ cron: '0 12 * * *' }, { now: localNoon, lock: 'free' }),
    ).toEqual({
      kind: 'start',
      scheduledAt: localNoon,
      nextAt: new Date(2026, 11, 30, 12).getTime(),
    })
  })

  it('recovers a fixed time in the spring gap at the first valid instant', () => {
    const now = time('2026-03-08T07:04Z')
    expect(
      workflows.factoryScheduleDecision(
        { cron: '30 2 * * *', timezone: 'America/New_York' },
        { now, lock: 'free' },
      ),
    ).toEqual({
      kind: 'start',
      scheduledAt: time('2026-03-08T07:00Z'),
      nextAt: time('2026-03-09T06:30Z'),
    })
  })

  it('accounts for the repeated fixed time only once on fall-back', () => {
    const now = time('2026-11-01T06:30Z')
    const lastStartedAt = time('2026-11-01T05:30Z')
    expect(
      workflows.factoryScheduleDecision(
        { cron: '30 1 * * *', timezone: 'America/New_York' },
        { now, lastStartedAt, lock: 'free' },
      ),
    ).toMatchObject({ kind: 'skip', reason: 'not due', nextAt: time('2026-11-02T06:30Z') })
  })
})
