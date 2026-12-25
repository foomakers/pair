import { runGate, type FactReader } from '.'
import { readGateTargets } from '../kinds'

const facts = (over: Partial<FactReader> = {}): FactReader => ({
  ci: async () => 'green',
  head: async () => 'h1',
  reviewedHead: async () => 'h1',
  reviewApproved: async () => true,
  openPrerequisites: async () => [],
  ...over,
})
const registry = { a: 'cmd-a', b: 'cmd-b' }
const ran: string[] = []
const run = (fail?: string) => async (command: string) => {
  ran.push(command)
  return { code: command === fail ? 1 : 0, output: `out ${command}` }
}
beforeEach(() => (ran.length = 0))

describe('gate gates (#680 AC-1)', () => {
  it('runs registry commands in order', async () => {
    const result = await runGate({ gates: ['b', 'a'] }, { registry, run: run(), facts: facts() })
    expect(result.status).toBe('ok')
    expect(ran).toEqual(['cmd-b', 'cmd-a'])
  })
  it('fails at the first failure with its output, running no later gate', async () => {
    const result = await runGate(
      { gates: ['a', 'b'] },
      { registry, run: run('cmd-a'), facts: facts() },
    )
    expect(result).toMatchObject({
      status: 'failed',
      reason: 'gate-failed: a',
      detail: 'out cmd-a',
    })
    expect(ran).toEqual(['cmd-a'])
  })
  it('fails on an unknown key without running anything', async () => {
    const result = await runGate({ gates: ['zzz'] }, { registry, run: run(), facts: facts() })
    expect(result).toMatchObject({ status: 'failed', reason: 'unknown-gate' })
    expect(ran).toEqual([])
  })
})

describe('gate without platform facts', () => {
  it('blocks checks without an adapter and still runs registry gates (R747-02)', async () => {
    expect(await runGate({ gates: ['a'] }, { registry, run: run() })).toMatchObject({
      status: 'ok',
    })
    expect(await runGate({ checks: ['ci-green'] }, { registry, run: run() })).toMatchObject({
      status: 'blocked',
      reason: 'no-platform-adapter',
    })
  })
})

describe('gate checks (#680 AC-2)', () => {
  const only = (
    check: 'head-unchanged' | 'review-approved' | 'prerequisites-done',
    over: Partial<FactReader>,
  ) => runGate({ checks: [check] }, { registry, run: run(), facts: facts(over) })

  it.each([
    ['head-unchanged', {}, 'ok'],
    ['head-unchanged', { head: async () => 'h2' }, 'head-changed'],
    ['head-unchanged', { reviewedHead: async () => undefined }, 'head-changed'],
    ['review-approved', {}, 'ok'],
    ['review-approved', { reviewApproved: async () => false }, 'review-not-approved'],
    ['prerequisites-done', {}, 'ok'],
    ['prerequisites-done', { openPrerequisites: async () => ['12'] }, 'prerequisites-open: 12'],
  ] as const)('%s with %#: %s', async (check, over, expected) => {
    const result = await only(check, over)
    expect(expected === 'ok' ? result.status : result.reason).toBe(expected)
  })

  it('ci-green fails at once on red CI', async () => {
    const result = await runGate(
      { checks: ['ci-green'] },
      { registry, run: run(), facts: facts({ ci: async () => 'red' }) },
    )
    expect(result.reason).toBe('ci-red')
  })
  it('ci-green waits while pending, then passes', async () => {
    const answers = ['pending', 'pending', 'green'] as const
    let i = 0
    const sleeps: number[] = []
    const result = await runGate(
      { checks: ['ci-green'] },
      {
        registry,
        run: run(),
        facts: facts({ ci: async () => answers[i++] ?? 'green' }),
        sleep: async ms => void sleeps.push(ms),
        pollMs: 5,
      },
    )
    expect(result.status).toBe('ok')
    expect(sleeps).toEqual([5, 5])
  })
  it('ci-green expires at its timeout with reason ci-timeout', async () => {
    let t = 0
    const result = await runGate(
      { checks: ['ci-green'], 'timeout-minutes': 2 },
      {
        registry,
        run: run(),
        facts: facts({ ci: async () => 'pending' }),
        sleep: async ms => void (t += ms),
        now: () => t,
        pollMs: 60_000,
      },
    )
    expect(result.reason).toBe('ci-timeout')
    expect(t).toBe(120_000)
  })
  it('does not wait past the configured timeout (#726 AC-1)', async () => {
    let t = 0
    const result = await runGate(
      { checks: ['ci-green'], 'timeout-minutes': 1 },
      {
        registry,
        run: run(),
        facts: facts({ ci: async () => 'pending' }),
        sleep: async ms => void (t += ms),
        now: () => t,
        pollMs: 40_000,
      },
    )
    expect(result.reason).toBe('ci-timeout')
    expect(t).toBe(60_000)
  })
})

it('blocks a check when platform facts cannot be read (R747-02)', async () => {
  const result = await runGate(
    { checks: ['ci-green'] },
    {
      registry,
      run: run(),
      facts: facts({
        ci: async () => {
          throw new Error('offline')
        },
      }),
    },
  )
  expect(result).toMatchObject({ status: 'blocked', reason: 'fact-unreadable', detail: 'offline' })
})

it('does not accept a green read that finishes after the CI deadline (#726 T-5)', async () => {
  let time = 0
  const result = await runGate(
    { checks: ['ci-green'], 'timeout-minutes': 1 },
    {
      registry,
      run: run(),
      now: () => time,
      facts: facts({
        ci: async () => {
          time = 60_001
          return 'green'
        },
      }),
    },
  )
  expect(result).toMatchObject({ status: 'failed', reason: 'ci-timeout' })
})

it.each([
  [false, 'host command timed out after 30000ms'],
  [true, 'host command timed out after 30000ms'],
  [false, 'workflow-cards: 0 of unknown cards read: host command timed out after 180000ms'],
  [false, 'workflow-cards: 0 of 21 cards read: host command timed out after 180000ms'],
  [true, 'workflow-dependencies: 10 of 21 cards read: host command timed out after 180000ms'],
])(
  '#940 retries a timed-out head read only once (persistent=%s) for %s',
  async (persistent, message) => {
    let reads = 0
    const result = await runGate(
      { checks: ['head-unchanged'] },
      {
        registry,
        run: run(),
        facts: facts({
          head: async () => {
            reads++
            if (reads === 1 || persistent) throw new Error(message)
            return 'h1'
          },
        }),
      },
    )
    expect(reads).toBe(2)
    expect(result.status).toBe(persistent ? 'blocked' : 'ok')
  },
)

describe('policy-required base update (#752 AC2)', () => {
  const decision = (
    update: () => Promise<'required' | 'current'>,
    over: Partial<FactReader> = {},
  ) =>
    runGate(
      { checks: ['head-unchanged', 'ci-green', 'base-current'] as never },
      {
        registry,
        run: run(),
        facts: facts({ ...over, baseUpdate: update } as Partial<FactReader>),
      },
    )

  it('signals alignment only when policy requires an update', async () => {
    expect(await decision(async () => 'required')).toMatchObject({
      status: 'ok',
      result: 'update-required',
    })
  })

  it('passes without an alignment signal when current', async () => {
    const result = await decision(async () => 'current')
    expect(result.status).toBe('ok')
    expect(result.result).not.toBe('update-required')
  })

  it.each([
    ['head moved', { head: async () => 'h2' }, 'head-changed'],
    ['CI failed', { ci: async () => 'red' as const }, 'ci-red'],
  ])('%s cannot authorize alignment', async (_label, over, reason) => {
    const result = await decision(async () => 'required', over)
    expect(result).toMatchObject({ status: 'failed', reason })
    expect(result.result).not.toBe('update-required')
  })

  it('does not signal alignment when a later check fails', async () => {
    const result = await runGate(
      { checks: ['base-current', 'ci-green'] as never },
      {
        registry,
        run: run(),
        facts: facts({
          ci: async () => 'red',
          baseUpdate: async () => 'required',
        } as Partial<FactReader>),
      },
    )
    expect(result).toMatchObject({ status: 'failed', reason: 'ci-red' })
    expect(result.result).not.toBe('update-required')
  })

  it('blocks an unreadable decision without an alignment signal', async () => {
    const result = await decision(async () => {
      throw new Error('unreadable policy')
    })
    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'fact-unreadable',
      detail: 'unreadable policy',
    })
    expect(result.result).not.toBe('update-required')
  })
})

describe('gate-targets', () => {
  const registry = { a: 'cmd-a', b: 'cmd-b', c: 'cmd-c' }
  const targets = { increment: ['a', 'b'], pr: ['c'] }
  const ran: string[] = []
  const run = (fail?: string) => async (command: string) => {
    ran.push(command)
    return { code: command === fail ? 1 : 0, output: `out ${command}` }
  }
  beforeEach(() => (ran.length = 0))

  describe('readGateTargets', () => {
    const text = [
      '### Custom Gate Registry',
      '',
      '| Order | Key | Command | Target |',
      '| --- | --- | --- | --- |',
      '| 1 | a | `cmd-a` | increment |',
      '| 2 | b | `cmd-b` | increment, pr |',
      '| 3 | c | `cmd-c` | |',
    ].join('\n')

    it('lists the keys of each target in row order; a blank Target belongs to every target', () => {
      expect(readGateTargets(text)).toEqual({ increment: ['a', 'b', 'c'], pr: ['b', 'c'] })
    })
    it('has no target without a Target column', () => {
      expect(
        readGateTargets('### Custom Gate Registry\n\n| Key | Command |\n| --- | --- |\n| a | x |'),
      ).toEqual({})
    })
  })

  describe('gate: gates entries are keys, target:<name> or command:<line>', () => {
    it('runs each entry in order: a key, the rows of a target, a command', async () => {
      const result = await runGate(
        { gates: ['c', 'target:increment', 'command:echo done'] },
        { registry, targets, run: run() },
      )
      expect(result.status).toBe('ok')
      expect(ran).toEqual(['cmd-c', 'cmd-a', 'cmd-b', 'echo done'])
    })
    it('fails at the first failing command, running no later entry', async () => {
      const result = await runGate(
        { gates: ['command:one', 'command:two'] },
        { registry, targets, run: run('one') },
      )
      expect(result).toMatchObject({ status: 'failed', reason: 'gate-failed: command:one' })
      expect(ran).toEqual(['one'])
    })
    it('fails on a target the registry does not hold', async () => {
      const result = await runGate({ gates: ['target:release'] }, { registry, targets, run: run() })
      expect(result).toMatchObject({ status: 'failed', reason: 'unknown-gate' })
      expect(ran).toEqual([])
    })
  })
})
