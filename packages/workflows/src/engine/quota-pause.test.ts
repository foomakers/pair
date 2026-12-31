import { createQuotaPause } from '.'
import { createMemoryFiles } from './memory-files'

it('#922 AC5 waits exactly 70 minutes by default and parks every driver one ms beyond', async () => {
  const shared = { files: createMemoryFiles(), dir: '/runs/.quota' }
  let now = 1_000
  const driver = () =>
    createQuotaPause(shared, {
      now: () => now,
      sleep: async ms => {
        now += ms
      },
      acquire: () => () => {},
      announce: () => {},
    })
  const boundary = now + 70 * 60_000
  await expect(driver().pause(boundary)).resolves.toBe(true)
  expect(now).toBe(boundary)

  const later = now + 70 * 60_000 + 1
  await expect(driver().pause(later)).rejects.toThrow(/rate limit|quota/i)
  await expect(driver().wait()).rejects.toThrow(/rate limit|quota/i)
  expect(now).toBe(boundary)
})

it('#922 AC2 AC3 AC7 keeps the latest reset across sleeping and relaunched drivers', async () => {
  vi.useFakeTimers({ now: 0 })
  try {
    const shared = { files: createMemoryFiles(), dir: '/runs/.quota' }
    const driver = () =>
      createQuotaPause(shared, {
        now: Date.now,
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
        acquire: () => () => {},
        announce: () => {},
      })
    const first = driver().pause(600_000).then(Date.now)
    await vi.advanceTimersByTimeAsync(120_000)
    const extended = driver().pause(900_000).then(Date.now)
    await vi.advanceTimersByTimeAsync(60_000)
    const shorter = driver().pause(420_000).then(Date.now)
    await vi.advanceTimersByTimeAsync(60_000)
    const relaunched = driver().wait().then(Date.now)

    await vi.runAllTimersAsync()
    expect(await Promise.all([first, extended, shorter, relaunched])).toEqual([
      900_000, 900_000, 900_000, 900_000,
    ])
  } finally {
    vi.useRealTimers()
  }
})

it('#922 AC5 parks sleeping peers promptly when another process extends the reset (Q922-04)', async () => {
  vi.useFakeTimers({ now: 0 })
  try {
    const shared = { files: createMemoryFiles(), dir: '/runs/.quota' }
    const driver = () =>
      createQuotaPause(shared, {
        now: Date.now,
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
        acquire: () => () => {},
        announce: () => {},
      })
    const sleeper = driver()
    const waiting = sleeper.pause(60 * 60_000).catch(error => error)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    const resetAt = 90 * 60_000
    await expect(driver().pause(resetAt)).rejects.toMatchObject({ resetAt })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sleeper.parked()).toMatchObject({ resetAt })
    expect(await waiting).toMatchObject({ resetAt })
  } finally {
    vi.useRealTimers()
  }
})
