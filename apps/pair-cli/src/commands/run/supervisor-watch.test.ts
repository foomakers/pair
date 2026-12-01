import { describe, expect, it, vi } from 'vitest'
import type { SupervisorEvent } from '@pair/workflows'
import { createWatcher } from './supervisor-watch'

type Session = { handle: (name: string, input: unknown) => Promise<string>; history: unknown[] }

function setup(overrides: Record<string, unknown> = {}) {
  const sessions: Session[] = []
  const ends: (() => void)[] = []
  const notes: string[] = []
  const decisions: { directive: Record<string, unknown>; result: string }[] = []
  const waits: string[] = []
  let applied = 0
  const watcher = createWatcher({
    budget: () => 3 - applied,
    stepKind: () => 'implement',
    append: async entry => {
      decisions.push(entry)
      if (entry.result === 'applied') applied++
    },
    note: async text => {
      notes.push(text)
    },
    wait: async duration => {
      waits.push(duration)
    },
    history: () => ['saved-history'],
    launch: session => {
      sessions.push(session)
      return new Promise<void>((resolve, reject) => {
        ends.push(() => resolve())
        if (overrides['crashFirst'] && sessions.length === 1) reject(new Error('crashed'))
      })
    },
    graceMs: 20,
    blockWaitMs: 20,
    maxRelaunches: 2,
    ...overrides,
  })
  const blockEvent = (name = 'blocked'): SupervisorEvent => ({
    event: name,
    run: { id: 'r', workflow: 'quick', card: '740', step: 'build', attempt: 1 },
    diagnosis: { status: 'blocked', summary: 'dirty' } as never,
    history: [],
  })
  return { watcher, sessions, ends, notes, decisions, waits, blockEvent }
}

const tool = (s: ReturnType<typeof setup>, name: string, input: unknown = {}) =>
  s.sessions[0]!.handle(name, input)
const nextEvent = async (s: ReturnType<typeof setup>) =>
  JSON.parse(await tool(s, 'next-event')) as { event: string; step?: string }

describe('#740 T-4: watcher lifecycle (AC-1, AC-7)', () => {
  it('launches the supervisor once and hands it the saved history', async () => {
    const s = setup()
    s.watcher.start()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    s.watcher.emit({ event: 'step-end', step: 'build', status: 'ok' })
    expect(s.sessions).toHaveLength(1)
    expect(s.sessions[0]!.history).toEqual(['saved-history'])
  })

  it('on run end sends run-end, then run-ended, and waits for the supervisor to stop', async () => {
    const s = setup()
    s.watcher.start()
    const finished = s.watcher.finish({ status: 'ok' })
    expect((await nextEvent(s)).event).toBe('run-end')
    expect(await tool(s, 'next-event')).toBe('run-ended')
    await tool(s, 'note', { text: 'final note' })
    s.ends[0]!()
    const summary = await finished
    expect(s.notes).toEqual(['final note'])
    expect(summary).toMatchObject({ notes: 1, relaunches: 0 })
    expect(s.sessions).toHaveLength(1)
  })

  it('does not hang the run when the supervisor ignores run-end', async () => {
    const s = setup()
    s.watcher.start()
    await expect(s.watcher.finish({ status: 'ok' })).resolves.toMatchObject({ events: 1 })
  })
})

describe('#740 T-4: events and block events (AC-2, AC-5)', () => {
  it('delivers a block in `on` to the watching supervisor and returns its directive', async () => {
    const s = setup()
    s.watcher.start()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    const answer = s.watcher.supervise(s.blockEvent())
    expect((await nextEvent(s)).event).toBe('step-start')
    expect((await nextEvent(s)).event).toBe('blocked')
    expect(await tool(s, 'retry', { prompt: 'again', note: 'n' })).toBe('applied')
    expect(await answer).toEqual({ do: 'retry', prompt: 'again', note: 'n' })
    expect(s.sessions).toHaveLength(1)
  })

  it('gives up on a block the supervisor never answers', async () => {
    const s = setup()
    s.watcher.start()
    await expect(s.watcher.supervise(s.blockEvent())).resolves.toBeUndefined()
  })

  it('only allows kill after exhaustion', async () => {
    const s = setup()
    s.watcher.start()
    const answer = s.watcher.supervise(s.blockEvent('exhausted'))
    await nextEvent(s)
    expect(await tool(s, 'retry', { note: 'n' })).toBe('refused: unsupported directive')
    expect(await tool(s, 'kill', { note: 'n' })).toBe('applied')
    expect(await answer).toMatchObject({ do: 'kill' })
  })
})

describe('#740 T-4: proactive directives (AC-4)', () => {
  it('validates and applies a proactive directive at the step outcome, with the same budget', async () => {
    const s = setup()
    s.watcher.start()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    expect(await tool(s, 'park', { note: 'drifting' })).toBe('applied')
    expect(await s.watcher.takeProactive()).toEqual({ do: 'park', note: 'drifting' })
    expect(await s.watcher.takeProactive()).toBeUndefined()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    await tool(s, 'park', { note: '2' })
    await s.watcher.takeProactive()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    await tool(s, 'park', { note: '3' })
    await s.watcher.takeProactive()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    expect(await tool(s, 'park', { note: '4' })).toBe('refused: budget exhausted')
  })

  it('tells the supervisor each outcome as an applied or refused event', async () => {
    const s = setup()
    s.watcher.start()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    await tool(s, 'continue', { note: 'n' })
    await tool(s, 'bogus', {})
    const seen = [await nextEvent(s), await nextEvent(s), await nextEvent(s)]
    expect(seen.map(event => event.event)).toEqual(['step-start', 'applied', 'refused'])
  })

  it('refuses a directive when no step is running', async () => {
    const s = setup()
    s.watcher.start()
    expect(await tool(s, 'kill', { note: 'n' })).toBe('refused: no active step')
  })

  it('refuses ask-human outside a block event', async () => {
    const s = setup()
    s.watcher.start()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    expect(await tool(s, 'ask-human', { question: 'q', note: 'n' })).toBe(
      'refused: unsupported directive',
    )
  })

  it('records every decision through append', async () => {
    const s = setup()
    s.watcher.start()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    await tool(s, 'kill', { note: 'n' })
    expect(s.decisions).toEqual([{ directive: { do: 'kill', note: 'n' }, result: 'applied' }])
  })
})

describe('#740 T-3/T-4: stall (AC-3)', () => {
  it('emits stall for the running step and kills only on a kill directive', async () => {
    const s = setup()
    s.watcher.start()
    const kills: string[] = []
    const watch = s.watcher.stallWatch('build')
    watch.bind({ kill: () => kills.push('kill'), acknowledge: () => kills.push('ack') })
    s.watcher.emit({ event: 'step-start', step: 'build' })
    watch.onStall()
    expect(await nextEvent(s)).toEqual({ event: 'step-start', step: 'build' })
    expect(await nextEvent(s)).toEqual({ event: 'stall', step: 'build' })
    await tool(s, 'retry', { note: 'n' })
    expect(kills).toEqual(['ack'])
    await tool(s, 'kill', { note: 'n' })
    expect(kills).toEqual(['ack', 'kill'])
  })
})

describe('#740 T-4: supervisor down (AC-8)', () => {
  it('relaunches a crashed supervisor with the history while the run goes on', async () => {
    const s = setup({ crashFirst: true })
    s.watcher.start()
    s.watcher.emit({ event: 'step-start', step: 'build' })
    await vi.waitFor(() => expect(s.sessions).toHaveLength(2))
    expect(s.sessions[1]!.history).toEqual(['saved-history'])
    const summary = await s.watcher.finish({ status: 'ok' })
    expect(summary.relaunches).toBe(1)
  })

  it('stops relaunching after the cap and no longer holds the run on a block', async () => {
    const launch = vi.fn(() => Promise.reject(new Error('crashed')))
    const s = setup({ launch })
    s.watcher.start()
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(3))
    await expect(s.watcher.supervise(s.blockEvent())).resolves.toBeUndefined()
    const summary = await s.watcher.finish({ status: 'ok' })
    expect(summary).toMatchObject({ relaunches: 2, down: true })
  })
})

describe('#740 F-1: event not lost after a relaunch (AC-8)', () => {
  it('delivers the next event to the relaunched supervisor, not to the dead session waiter', async () => {
    const sessions: Session[] = []
    const crash: (() => void)[] = []
    const watcher = createWatcher({
      budget: () => 3,
      stepKind: () => 'implement',
      append: async () => {},
      note: async () => {},
      wait: async () => {},
      history: () => [],
      launch: session => {
        sessions.push(session)
        return new Promise<void>((_, reject) => crash.push(() => reject(new Error('crashed'))))
      },
      graceMs: 20,
      blockWaitMs: 20,
      maxRelaunches: 2,
    })
    watcher.start()
    void sessions[0]!.handle('next-event', {})
    crash[0]!()
    await vi.waitFor(() => expect(sessions).toHaveLength(2))
    const next = sessions[1]!.handle('next-event', {})
    watcher.emit({ event: 'stall', step: 'build' })
    expect(JSON.parse(await next)).toEqual({ event: 'stall', step: 'build' })
  })
})
