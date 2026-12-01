import { next, record, recordFault, requireState, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'
import { createEventQueue, type WatchEvent } from './watch'

describe('#740 T-1: watch event queue (AC-2, AC-5)', () => {
  it('delivers events in order, none dropped, when the consumer is slower than the producer', async () => {
    const queue = createEventQueue()
    queue.push({ event: 'step-start', step: 'a' })
    queue.push({ event: 'step-end', step: 'a' })
    queue.push({ event: 'blocked', step: 'b' })
    expect([await queue.next(), await queue.next(), await queue.next()]).toEqual([
      { event: 'step-start', step: 'a' },
      { event: 'step-end', step: 'a' },
      { event: 'blocked', step: 'b' },
    ])
  })

  it('answers a waiting consumer at the next event', async () => {
    const queue = createEventQueue()
    const waiting = queue.next()
    queue.push({ event: 'stall', step: 'a' })
    expect(await waiting).toEqual({ event: 'stall', step: 'a' })
  })

  it('serves queued events after close, then ends with undefined', async () => {
    const queue = createEventQueue()
    const waiting = queue.next()
    queue.push({ event: 'run-end' })
    queue.close()
    expect(await waiting).toEqual({ event: 'run-end' })
    expect(await queue.next()).toBeUndefined()
  })

  it('releases a waiting consumer with undefined when closed', async () => {
    const queue = createEventQueue()
    const waiting = queue.next()
    queue.close()
    expect(await waiting).toBeUndefined()
  })
})

describe('#740 T-1: engine emits step events (AC-2)', () => {
  it('emits step-start when a step launches and step-end when it is recorded', async () => {
    const events: WatchEvent[] = []
    const run = {
      dir: '/main/.pair/working/runs/quick-740',
      files: createMemoryFiles(),
      emit: event => events.push(event),
    } satisfies RunDirectory
    await start(
      run,
      {
        file: 'workflows/quick.yaml',
        text: 'version: 1\nname: quick\nsteps:\n  build:\n    kind: implement\n',
      },
      { card: '740' },
    )
    const launch = (await next(run)).ready[0]!
    await record(run, launch.id, { status: 'blocked', summary: 'dirty', reason: 'dirty' })

    expect(events).toEqual([
      { event: 'step-start', step: 'build' },
      { event: 'step-end', step: 'build', status: 'blocked' },
    ])
  })
})

describe('#740 T-4: proactive directives and watch-mode triggers (AC-4, AC-3)', () => {
  const text = (mode: string, on: string) =>
    `version: 1\nname: quick\nsupervisor: { uses: supervisor, mode: ${mode}, on: [${on}] }\nsteps:\n  build:\n    kind: implement\n    escalate: { blocked: stop, failed: stop }\n`
  const blocked = { status: 'blocked', summary: 'dirty', reason: 'dirty' }
  const open = async (mode: string, on: string, extra: Partial<RunDirectory>) => {
    const calls: string[] = []
    const run = {
      dir: '/main/.pair/working/runs/quick-740',
      files: createMemoryFiles(),
      supervise: async (event: { event: string }) => {
        calls.push(event.event)
      },
      ...extra,
    } satisfies RunDirectory
    await start(run, { file: 'workflows/quick.yaml', text: text(mode, on) }, { card: '740' })
    return { run, calls, launch: (await next(run)).ready[0]! }
  }

  it('applies a proactive kill at the step outcome even when the outcome is not listed', async () => {
    const { run, launch, calls } = await open('watch', 'failed', {
      takeProactive: async () => ({ do: 'kill', note: 'drifting' }),
    })
    await record(run, launch.id, blocked)
    expect(requireState(run).steps['build']).toMatchObject({
      state: 'failed',
      reason: 'supervisor-kill',
    })
    expect(calls).toEqual([])
  })

  it('a proactive directive wins over the block event: the watcher is not asked twice', async () => {
    const { run, launch, calls } = await open('watch', 'blocked', {
      takeProactive: async () => ({ do: 'park', note: 'later' }),
    })
    await record(run, launch.id, blocked)
    expect(requireState(run).steps['build']?.state).toBe('needs-decision')
    expect(calls).toEqual([])
  })

  it('lists a block in `on` to the watcher through supervise, as a block event', async () => {
    const { run, launch, calls } = await open('watch', 'blocked', {
      takeProactive: async () => undefined,
    })
    await record(run, launch.id, blocked)
    expect(calls).toEqual(['blocked'])
  })

  it('does not report a watchdog stall a second time in watch mode: the host already emitted it', async () => {
    const { run, launch, calls } = await open('watch', 'stall', {
      takeProactive: async () => undefined,
    })
    await recordFault(run, launch, { kind: 'idle', detail: 'watchdog timeout' })
    await record(run, launch.id, blocked)
    expect(calls).toEqual([])
  })
})
