import { createQuotaPause } from '.'
import { createMemoryFiles } from './memory-files'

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
