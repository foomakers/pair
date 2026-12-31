import { describe, expect, it, vi } from 'vitest'
import { InMemoryFileSystemService } from '@pair/content-ops/test-utils/in-memory-fs'
import { acquireRunLock } from './run-lock'
import { checkpointVersion } from './workflow-saved-state'
import { refreshCompletedCard, scheduleWorkflowCards } from './workflow-batch'

vi.mock('./run-lock', () => ({ acquireRunLock: vi.fn() }))

it.each([false, true])('shows an external checkpoint ending (loop exhausted: %s)', exhausted => {
  const fs = new InMemoryFileSystemService(
    {
      '/run/workflow.yaml': `version: 1
name: delivery
steps:
  loop:
    kind: loop
    until: review
    max: 12
    on-max: escalate
    steps:
      review: { kind: generic, skill: sample }
`,
      '/run/state.json': JSON.stringify({
        schemaVersion: 1,
        workflow: { name: 'delivery' },
        card: '750',
        steps: { loop: { state: 'running' }, 'loop/review': { state: 'running' } },
        loops: { loop: { round: 12, max: 12 } },
      }),
    },
    '/',
    '/',
  )
  vi.mocked(acquireRunLock).mockReturnValue({ kind: 'run-locked' })
  const sink = { inPlace: true, event: vi.fn(), log: vi.fn(), finish: vi.fn() }
  const result = {
    id: '750',
    outcome: 'parked' as const,
    observedCheckpoint: { runDir: '/run', version: 'previous', workflow: 'delivery' },
  }
  expect(refreshCompletedCard(fs, sink, result)).toBeUndefined()
  expect(sink.event.mock.calls.map(([event]) => event)).toEqual([
    { event: 'card-start', card: '750' },
    { event: 'stage', card: '750', stage: 'loop/review' },
  ])
  refreshCompletedCard(fs, sink, result)
  expect(sink.event).toHaveBeenCalledTimes(2)
  if (exhausted) {
    const state = JSON.parse(fs.readFileSync('/run/state.json'))
    state.steps.loop = { state: 'exhausted', reason: 'loop-max', summary: 'loop reached 12 rounds' }
    state.steps['loop/review'] = { state: 'failed', summary: 'findings remain' }
    state.loops.loop.exhausted = true
    fs.writeFileSync('/run/state.json', JSON.stringify(state))
  }
  if (!exhausted) result.observedCheckpoint.version = checkpointVersion(fs, '/run')
  vi.mocked(acquireRunLock).mockReturnValue({ kind: 'acquired', release: vi.fn() })
  refreshCompletedCard(fs, sink, result)
  expect(sink.event).toHaveBeenLastCalledWith({
    event: 'card-end',
    card: '750',
    status: exhausted ? 'awaiting-human' : 'interrupted',
    reason: exhausted ? 'loop reached 12 rounds' : 'worker exited before settling the step',
  })
  if (exhausted)
    expect(sink.log).toHaveBeenCalledWith('[750]   Run: last step failed — findings remain')
})

describe('workflow scheduling (#678 AC-4, AC-5, AC-6)', () => {
  it.each([{ reads: [99, 100] }, { reads: [99, 99, 100] }, { reads: [100] }])(
    '#918 AC1 AC5 launches one retry at 100 ms with clock reads $reads',
    async ({ reads }) => {
      let now = 0
      const delay = {
        until: () => 100,
        now: () => {
          now = Math.max(now, reads.shift() ?? now)
          return now
        },
        sleep: async (ms: number) => void (now += ms),
      }
      const launches: number[] = []
      await scheduleWorkflowCards(
        [{ id: '918', prerequisites: [] }],
        { limit: 1, delay },
        new Map(),
        async ({ id }) => {
          launches.push(now)
          return { id, outcome: 'done' }
        },
      )
      expect(launches).toEqual([100])
    },
  )

  it('resumes a parked card once its checkpoint becomes ready while its peer is active', async () => {
    vi.useFakeTimers()
    try {
      const cards = [
        { id: '750', prerequisites: [] },
        { id: '757', prerequisites: [] },
        { id: '756', prerequisites: [] },
        { id: '758', prerequisites: ['757'] },
      ]
      let ready = false
      const launches: string[] = []
      let finish!: () => void
      const peer = new Promise<void>(resolve => {
        finish = resolve
      })
      const running = scheduleWorkflowCards(
        cards,
        {
          limit: 2,
          polling: {
            intervalMs: 30_000,
            watches: result => result.id === '757' && result.outcome === 'parked',
            ready: () => ready,
          },
        },
        new Map(),
        async ({ id }) => {
          launches.push(id)
          if (id === '750') await peer
          return { id, outcome: id === '757' && !ready ? 'parked' : 'done' }
        },
      )
      await vi.advanceTimersByTimeAsync(30_000)
      expect(launches).toEqual(['750', '757', '756'])
      ready = true
      await vi.advanceTimersByTimeAsync(60_000)
      expect(launches).toEqual(['750', '757', '756', '757', '758'])
      finish()
      expect((await running).map(result => result.outcome)).toEqual([
        'done',
        'done',
        'done',
        'done',
      ])
    } finally {
      vi.useRealTimers()
    }
  })
  it('fills slots in order and releases a dependent only after success', async () => {
    const launches: string[] = []
    const finish = new Map<string, () => void>()
    let announceDependent!: () => void
    const dependentStarted = new Promise<void>(resolve => {
      announceDependent = resolve
    })
    const cards = [
      { id: '12', prerequisites: ['9'] },
      { id: '9', prerequisites: [] },
      { id: '10', prerequisites: [] },
      { id: '11', prerequisites: ['10'] },
    ]
    const running = scheduleWorkflowCards(cards, { limit: 2 }, new Map(), async ({ id }) => {
      launches.push(id)
      if (id === '12') announceDependent()
      await new Promise<void>(resolve => finish.set(id, resolve))
      return { id, outcome: id === '10' ? 'failed' : 'done' }
    })
    await Promise.resolve()
    expect(launches).toEqual(['9', '10'])
    finish.get('9')?.()
    finish.get('10')?.()
    await dependentStarted
    finish.get('12')?.()
    expect((await running).map(card => [card.id, card.outcome])).toEqual([
      ['12', 'done'],
      ['9', 'done'],
      ['10', 'failed'],
      ['11', 'waiting'],
    ])
  })

  it('refreshes pending dependencies after completion before starting the next card', async () => {
    const cards = [
      { id: '10', prerequisites: ['9'] },
      { id: '9', prerequisites: [] },
      { id: '11', prerequisites: [] },
    ]
    const launches: string[] = []
    const refreshDependencies = vi.fn(async (ids: readonly string[]) =>
      ids.map(id => ({ id, prerequisites: id === '10' ? ['11'] : [] })),
    )
    await scheduleWorkflowCards(
      cards,
      { limit: 1, refreshDependencies },
      new Map(),
      async ({ id }) => {
        launches.push(id)
        return { id, outcome: 'done' }
      },
    )
    expect(launches).toEqual(['9', '11', '10'])
    expect(refreshDependencies.mock.calls).toEqual([[['10', '11']], [['10']]])
  })

  it('starts a waiting card in the original batch when its external dependency closes', async () => {
    vi.useFakeTimers()
    try {
      const launch = vi.fn(async ({ id }: { id: string }) => ({ id, outcome: 'done' as const }))
      const readClosed = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(['742'])
      const refreshDependencies = vi.fn(async () => [{ id: '756', prerequisites: ['742'] }])
      const batch = scheduleWorkflowCards(
        [{ id: '756', prerequisites: ['742'] }],
        { limit: 1, refreshDependencies, external: { intervalMs: 30_000, readClosed } },
        new Map(),
        launch,
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(launch).not.toHaveBeenCalled()
      expect(readClosed.mock.calls).toEqual([[['742']]])
      expect(refreshDependencies).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(30_000)
      expect((await batch)[0]?.outcome).toBe('done')
      expect(refreshDependencies).toHaveBeenCalledExactlyOnceWith(['756'])
      expect(launch).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases a dependent only after another process merges a parked card from this batch', async () => {
    vi.useFakeTimers()
    try {
      const launch = vi.fn(async ({ id }: { id: string }) => ({
        id,
        outcome: id === '742' ? ('parked' as const) : ('done' as const),
      }))
      const readClosed = vi.fn(async () => ['742'])
      const readMerged = vi
        .fn<() => Promise<readonly string[]>>()
        .mockResolvedValueOnce([])
        .mockResolvedValue(['742'])
      const batch = scheduleWorkflowCards(
        [
          { id: '742', prerequisites: [] },
          { id: '756', prerequisites: ['742'] },
        ],
        { limit: 1, external: { intervalMs: 30_000, readClosed, readMerged } },
        new Map(),
        launch,
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(launch.mock.calls.map(([card]) => card.id)).toEqual(['742'])
      expect(readClosed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(launch.mock.calls.map(([card]) => card.id)).toEqual(['742'])
      await vi.advanceTimersByTimeAsync(30_000)
      expect((await batch).map(card => card.outcome)).toEqual(['done', 'done'])
      expect(launch.mock.calls.map(([card]) => card.id)).toEqual(['742', '756'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips a completed card and starts its dependent', async () => {
    const prior = new Map([['9', { id: '9', outcome: 'skipped' as const }]])
    const cards = [
      { id: '12', prerequisites: ['9'] },
      { id: '9', prerequisites: [] },
    ]
    const launched: string[] = []
    const result = await scheduleWorkflowCards(cards, { limit: 1 }, prior, async ({ id }) => {
      launched.push(id)
      return { id, outcome: 'done' }
    })
    expect(launched).toEqual(['12'])
    expect(result.map(card => card.outcome)).toEqual(['done', 'skipped'])
  })
})

it('reconciles an externally completed failure and starts its dependent without relaunching it', async () => {
  vi.useFakeTimers()
  try {
    const cards = [
      { id: '750', prerequisites: [] },
      { id: '757', prerequisites: [] },
      { id: '758', prerequisites: ['757'] },
    ]
    let externallyCompleted = false
    let finish!: () => void
    const peer = new Promise<void>(resolve => {
      finish = resolve
    })
    const launched: string[] = []
    const running = scheduleWorkflowCards(
      cards,
      {
        limit: 2,
        polling: {
          intervalMs: 30_000,
          watches: result => result.id === '757' && result.outcome === 'failed',
          keepsAlive: () => false,
          ready: () => false,
          refresh: result =>
            externallyCompleted && result.id === '757'
              ? { id: result.id, outcome: 'done' }
              : undefined,
        },
      },
      new Map(),
      async ({ id }) => {
        launched.push(id)
        if (id === '750') await peer
        return { id, outcome: id === '757' ? 'failed' : 'done' }
      },
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(launched).toEqual(['750', '757'])
    externallyCompleted = true
    await vi.advanceTimersByTimeAsync(30_000)
    expect(launched).toEqual(['750', '757', '758'])
    finish()
    expect((await running).map(result => result.outcome)).toEqual(['done', 'done', 'done'])
  } finally {
    vi.useRealTimers()
  }
})

it('keeps a recoverable gate waiting without using a slot and retries it when ready', async () => {
  vi.useFakeTimers()
  try {
    let ready = false
    const launches: string[] = []
    const cards = ['757', '750'].map(id => ({ id, prerequisites: [] }))
    const running = scheduleWorkflowCards(
      cards,
      {
        limit: 1,
        polling: {
          intervalMs: 30_000,
          watches: result => result.outcome === 'failed',
          keepsAlive: result => result.id === '757',
          ready: async () => ready,
        },
      },
      new Map(),
      async ({ id }) => {
        launches.push(id)
        return { id, outcome: id === '757' && !ready ? 'failed' : 'done' }
      },
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(launches).toEqual(['757', '750'])
    ready = true
    await vi.advanceTimersByTimeAsync(30_000)
    expect(launches).toEqual(['757', '750', '757'])
    expect((await running).map(result => result.outcome)).toEqual(['done', 'done'])
  } finally {
    vi.useRealTimers()
  }
})

describe.each(['darwin', 'linux'] as const)('platform %s: dependency blocking (#849)', platform => {
  it('does not launch a dependent card whose prerequisite failed', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...original, value: platform })
    try {
      const launches: string[] = []
      await scheduleWorkflowCards(
        [
          { id: '1', prerequisites: [] },
          { id: '2', prerequisites: ['1'] },
        ],
        { limit: 2 },
        new Map(),
        async ({ id }) => {
          launches.push(id)
          return { id, outcome: 'failed' }
        },
      )
      expect(launches).toEqual(['1'])
    } finally {
      Object.defineProperty(process, 'platform', original)
    }
  })
})
