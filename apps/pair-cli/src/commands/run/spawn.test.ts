import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest'
import {
  buildEngineArgs,
  DEFAULT_IDLE_TIMEOUT_SECONDS,
  resolveIdleTimeout,
  createWatchdog,
} from './spawn'
import { ENGINES } from './engines'

describe('buildEngineArgs', () => {
  it('puts the prompt last, as ONE argv element (never a shell string)', () => {
    const args = buildEngineArgs({
      engine: ENGINES.claude,
      promptText: '/pair-loop --root 212',
      cwd: '/project',
      autonomyArgs: [],
    })

    expect(args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--settings',
      '{"outputStyle":"default"}',
      '/pair-loop --root 212',
    ])
    expect(args.at(-1)).toBe('/pair-loop --root 212')
  })

  it('passes the working directory through the flag the engine map declares', () => {
    expect(
      buildEngineArgs({
        engine: ENGINES.opencode,
        promptText: 'go',
        cwd: '/project',
        autonomyArgs: [],
      }),
    ).toEqual(['run', '--format', 'json', '--dir', '/project', 'go'])
  })

  it('carries the autonomy args when the operator opted in', () => {
    expect(
      buildEngineArgs({
        engine: ENGINES.claude,
        promptText: 'go',
        cwd: '/project',
        autonomyArgs: ['--permission-mode', 'bypassPermissions'],
      }),
    ).toContain('bypassPermissions')
  })

  it('never constructs a merge command, on any engine or posture (AC10)', () => {
    for (const engine of Object.values(ENGINES)) {
      for (const autonomyArgs of [[], ['--auto'], ['--permission-mode', 'bypassPermissions']]) {
        const args = buildEngineArgs({
          engine,
          promptText: '/pair-loop --root 212',
          cwd: '/project',
          autonomyArgs,
        })

        expect(args.join(' ')).not.toMatch(/\bmerge\b/)
      }
    }
  })
})

describe('spawnIteration — engine env (US-573 AC7)', () => {
  it.each(['pi', 'opencode', 'codex'] as const)('%s gets no engine env of its own', id => {
    expect(ENGINES[id].env).toBeUndefined()
  })
})

describe('resolveIdleTimeout — precedence flag > ## Stop Predicate > pair.config.json > default (US-573 AC5)', () => {
  it.each([
    [
      { flag: 60, policy: 120, declared: 240 },
      { seconds: 60, source: '--idle-timeout' },
    ],
    [
      { policy: 120, declared: 240 },
      { seconds: 120, source: '## Stop Predicate idle-timeout' },
    ],
    [{ declared: 240 }, { seconds: 240, source: 'pair.config.json engine.idleTimeout' }],
    [{}, { seconds: DEFAULT_IDLE_TIMEOUT_SECONDS, source: 'default' }],
  ])('%o', (input, expected) => {
    expect(resolveIdleTimeout(input)).toEqual(expected)
  })

  it('the default is 30 minutes', () => {
    expect(DEFAULT_IDLE_TIMEOUT_SECONDS).toBe(1800)
  })
})

describe('US-623 AC3 — codex result channel (--output-last-message)', () => {
  it('buildEngineArgs adds the channel flag before the prompt only for an engine declaring it', () => {
    const base = { promptText: 'go', cwd: '/p', autonomyArgs: [], lastMessagePath: '/tmp/m.txt' }
    expect(buildEngineArgs({ ...base, engine: ENGINES.codex })).toEqual([
      'exec',
      '--json',
      '--output-last-message',
      '/tmp/m.txt',
      'go',
    ])
    expect(buildEngineArgs({ ...base, engine: ENGINES.claude })).not.toContain('/tmp/m.txt')
  })
})

describe('spawn-stall', () => {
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
})
