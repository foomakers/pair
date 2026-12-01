import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWatchdog } from './spawn'

// #740 AC-3: with a watcher attached, the first idle timeout emits `stall`, not a kill.
describe('#740 T-3: idle watchdog with a watcher', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function watched() {
    const kills: string[] = []
    const stalls: number[] = []
    const handles: { kill(): void; acknowledge(): void }[] = []
    const watchdog = createWatchdog(
      {
        idleTimeoutSeconds: 10,
        watch: { onStall: () => stalls.push(1), bind: handle => handles.push(handle) },
      },
      signal => kills.push(signal),
    )
    return { watchdog, kills, stalls, handle: () => handles[0]! }
  }

  it('emits stall at the first idle timeout and does not kill', () => {
    const { kills, stalls } = watched()
    vi.advanceTimersByTime(10_000)
    expect(stalls).toHaveLength(1)
    expect(kills).toEqual([])
  })

  it('kills after a second idle timeout with no directive', () => {
    const { kills, stalls, watchdog } = watched()
    vi.advanceTimersByTime(20_000)
    expect(stalls).toHaveLength(1)
    expect(kills).toEqual(['SIGTERM'])
    expect(watchdog.stopped()?.kind).toBe('idle')
  })

  it('kills at once on a kill directive', () => {
    const { kills, handle } = watched()
    vi.advanceTimersByTime(10_000)
    handle().kill()
    expect(kills).toEqual(['SIGTERM'])
  })

  it('does not kill after any other directive: the idle window starts over', () => {
    const { kills, stalls, handle } = watched()
    vi.advanceTimersByTime(10_000)
    handle().acknowledge()
    vi.advanceTimersByTime(9_000)
    expect(kills).toEqual([])
    vi.advanceTimersByTime(1_000)
    expect(stalls).toHaveLength(2)
  })

  it('without a watcher the first idle timeout kills, as before', () => {
    const kills: string[] = []
    createWatchdog({ idleTimeoutSeconds: 10 }, signal => kills.push(signal))
    vi.advanceTimersByTime(10_000)
    expect(kills).toEqual(['SIGTERM'])
  })
})
