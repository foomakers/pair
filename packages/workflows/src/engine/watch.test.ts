import { next, record, start, type RunDirectory } from '.'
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
