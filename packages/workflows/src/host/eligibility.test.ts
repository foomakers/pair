import { runSteps, type WorkflowHost } from '.'
import { start, type StepLaunch } from '../engine'
import { createMemoryFiles } from '../engine/memory-files'
import { readState } from '../engine/store'

const RUNS = '/main/.pair/working/runs'
const DIR = `${RUNS}/quick-627`
const WORKTREE = '/worktrees/627'
const HEAD = 'a'.repeat(40)
const START = Date.parse('2026-12-24T10:00:00Z')
const OK = { status: 'ok', summary: 'done' }
const IMPLEMENTED = { ...OK, branch: 'feature/US-627-x', pr: 12, head: HEAD }
const GATES = `  a: { kind: gate }
  b: { kind: gate }
  c: { kind: gate }
`

type Tracker = { closed: boolean; assignees: string[]; status: string; down?: string }

/** A run against a fake tracker: `during` changes the tracker, or answers, while a step runs. */
async function setup(
  steps: string,
  during: Record<string, (tracker: Tracker) => unknown> = {},
  over: Partial<WorkflowHost> = {},
) {
  const tracker: Tracker = { closed: false, assignees: ['alice'], status: 'Ready' }
  const files = createMemoryFiles()
  const reads: string[] = []
  const performed: string[] = []
  const answer = (step: StepLaunch, fallback: object) => {
    performed.push(step.id)
    vi.setSystemTime(Date.now() + 60_000)
    return (during[step.id]?.(tracker) as object | undefined) ?? fallback
  }
  const host: WorkflowHost = {
    files,
    style: 'slash',
    isSafeText: () => true,
    launch: async step => ({
      final: `\`\`\`json\n${JSON.stringify(answer(step, IMPLEMENTED))}\n\`\`\``,
    }),
    perform: async step => answer(step, OK),
    eligibility: {
      worktree: WORKTREE,
      async read(card) {
        reads.push(card)
        if (tracker.down !== undefined) throw new Error(tracker.down)
        return { closed: tracker.closed, assignees: [...tracker.assignees] }
      },
    },
    ...over,
  }
  const source = { text: `version: 1\nname: quick\nsteps:\n${steps}`, file: 'quick.yaml' }
  const run = async (host_: WorkflowHost = host) => {
    await start({ files, dir: DIR }, source, { card: '627' })
    return runSteps(host_, DIR)
  }
  const saved = (dir = DIR) => readState({ files, dir })?.eligibility
  const outcomes = (dir = DIR) =>
    saved(dir)?.boundaries.map(({ step, outcome }) => `${step}:${outcome}`)
  return { tracker, host, reads, performed, run, saved, outcomes }
}

const assignTo = (tracker: () => Tracker, login: string) => async () => {
  tracker().assignees = [login]
  return undefined
}

describe('#917 eligibility at the boundary between two steps', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('AC1, AC6: records a closed card with boundary, time, parked suggestion and worktree', async () => {
    const commentOnCard = vi.fn()
    const transition = vi.fn()
    const test = await setup(
      GATES,
      { a: card => void (card.closed = true) },
      { commentOnCard, transition },
    )

    expect((await test.run()).run).toBe('done')

    expect(test.saved()?.boundaries).toEqual([
      { step: 'a', at: '2026-12-24T10:00:00.000Z', outcome: 'eligible' },
      {
        step: 'b',
        at: '2026-12-24T10:01:00.000Z',
        outcome: 'ineligible',
        fact: 'closed',
        suggested: 'parked',
        worktree: WORKTREE,
      },
      expect.objectContaining({ step: 'c', outcome: 'ineligible', fact: 'closed' }),
    ])
    expect(test.performed).toEqual(['a', 'b', 'c'])
    expect(test.reads).toEqual(['627', '627', '627'])
    expect(commentOnCard).not.toHaveBeenCalled()
  })

  it.each([
    ['changed', ['bob']],
    ['removed', []],
  ])('AC2: records the old and new assignee when it is %s', async (_name, to) => {
    const test = await setup(GATES, { a: card => void (card.assignees = to) })
    expect((await test.run()).run).toBe('done')
    expect(test.saved()?.boundaries[1]).toMatchObject({
      step: 'b',
      outcome: 'ineligible',
      fact: 'assignee',
      from: ['alice'],
      to,
    })
  })

  describe('AC3: what the run itself writes', () => {
    it('stays eligible after a status transition', async () => {
      const test = await setup(GATES, { a: card => void (card.status = 'Review') })
      await test.run()
      expect(test.outcomes()).toEqual(['a:eligible', 'b:eligible', 'c:eligible'])
    })

    it('stays eligible after the assignment at the start, with one read per boundary', async () => {
      const test = await setup(
        '  implement: { kind: implement }\n  check: { kind: gate }\n',
        {},
        { assignCard: assignTo(() => test.tracker, 'runner') },
      )
      test.tracker.assignees = []
      await test.run()
      expect(test.outcomes()).toEqual(['implement:eligible', 'check:eligible'])
      expect(test.reads).toHaveLength(2)
    })

    it('compares with the assignee the run wrote at a later step', async () => {
      const test = await setup(
        `  a: { kind: gate }
  implement: { kind: implement, assign: runner }
  b: { kind: gate }
  c: { kind: gate }
`,
        { b: card => void (card.assignees = ['bob']) },
        { assignCard: assignTo(() => test.tracker, 'runner') },
      )
      await test.run()
      expect(test.outcomes()).toEqual([
        'a:eligible',
        'implement:eligible',
        'b:eligible',
        'c:ineligible',
      ])
      expect(test.saved()?.boundaries[3]).toMatchObject({ from: ['runner'], to: ['bob'] })
    })

    it('keeps reporting a reassignment when the run assignment changed nothing', async () => {
      const test = await setup(
        '  a: { kind: gate }\n  implement: { kind: implement, assign: runner }\n  b: { kind: gate }\n',
        { a: card => void (card.assignees = ['bob']) },
        { assignCard: async () => undefined },
      )
      await test.run()
      expect(test.outcomes()).toEqual(['a:eligible', 'implement:ineligible', 'b:ineligible'])
    })

    it('compares with the assignee the run wrote when a held step starts again', async () => {
      const answers = ['card held by bob']
      const test = await setup(
        '  a: { kind: gate }\n  implement: { kind: implement }\n  b: { kind: gate }\n',
        { a: card => void (card.assignees = ['bob']) },
        { assignCard: async () => answers.shift() ?? assignTo(() => test.tracker, 'runner')() },
      )
      expect((await test.run()).run).toBe('skipped')
      expect((await test.run()).run).toBe('done')
      expect(test.outcomes()).toEqual(['a:eligible', 'implement:ineligible', 'b:eligible'])
    })

    it('is unknown after an assignment it could not read back', async () => {
      const test = await setup(
        `  a: { kind: gate }
  implement: { kind: implement, assign: runner }
  b: { kind: gate }
  c: { kind: gate }
`,
        { implement: card => void delete card.down },
        {
          assignCard: async () => {
            test.tracker.assignees = ['runner']
            test.tracker.down = 'HTTP 502'
            return undefined
          },
        },
      )
      await test.run()
      expect(test.outcomes()).toEqual([
        'a:eligible',
        'implement:eligible',
        'b:unknown',
        'c:eligible',
      ])
    })

    it('stays eligible after the close at merge', async () => {
      const test = await setup(
        `  implement: { kind: implement, assign: none }
  land: { kind: merge }
  after: { kind: gate }
`,
        {
          land: card => {
            card.closed = true
            return { ...OK, merged: true, mergeCommit: HEAD }
          },
        },
      )
      expect((await test.run()).run).toBe('done')
      expect(test.outcomes()).toEqual(['implement:eligible', 'land:eligible', 'after:eligible'])
    })

    it.each([
      ['stays eligible after a step of the run moved it to Done', 'finish', 'eligible'],
      ['is ineligible when closed before that step ran', 'a', 'ineligible'],
    ])('%s', async (_name, closing, outcome) => {
      const test = await setup(
        `  a: { kind: gate }
  b: { kind: gate }
  finish: { kind: generic, skill: my-skill, state: Done }
  after: { kind: gate }
`,
        { [closing]: card => void (card.closed = true) },
      )
      expect((await test.run()).run).toBe('done')
      const next = closing === 'finish' ? 'after' : 'b'
      expect(test.outcomes()).toContain(`${next}:${outcome}`)
    })

    it('does not take the Done the parent run wrote for the card of a fan-out child', async () => {
      const test = await setup(
        `  discover: { kind: brainstorm, state: Done }
  set/one: { kind: generic, skill: my-skill, each: cards, each-group: set }
  set/two: { kind: gate, each-group: set }
`,
        {
          discover: () => ({ ...OK, cards: ['21'] }),
          'set/one': card => void (card.closed = true),
        },
        {
          readResultFacts: async () => ({ root: '627', cards: [{ id: '21', ancestors: ['627'] }] }),
        },
      )
      expect((await test.run()).run).toBe('done')
      expect(test.outcomes(`${RUNS}/quick-21`)).toEqual(['set/one:eligible', 'set/two:ineligible'])
    })
  })

  describe('AC4: tracker read unavailable', () => {
    it('records unknown at that boundary, goes on and compares again at the next one', async () => {
      const test = await setup(GATES, {
        a: card => void (card.down = 'HTTP 502'),
        b: card => {
          delete card.down
          card.assignees = ['bob']
        },
      })
      expect((await test.run()).run).toBe('done')
      expect(test.saved()?.boundaries[1]).toEqual({
        step: 'b',
        at: '2026-12-24T10:01:00.000Z',
        outcome: 'unknown',
        error: 'HTTP 502',
      })
      expect(test.saved()?.boundaries[2]).toMatchObject({ outcome: 'ineligible', to: ['bob'] })
    })

    it('stays unknown until it has facts to compare when the first read fails', async () => {
      const test = await setup(GATES, { a: card => void delete card.down })
      test.tracker.down = 'HTTP 502'
      await test.run()
      expect(test.outcomes()).toEqual(['a:unknown', 'b:unknown', 'c:eligible'])
    })

    it('never takes a closed card as the facts to compare with', async () => {
      const test = await setup(GATES, {
        a: card => {
          delete card.down
          card.closed = true
        },
      })
      test.tracker.down = 'HTTP 502'
      await test.run()
      expect(test.outcomes()).toEqual(['a:unknown', 'b:unknown', 'c:unknown'])
    })
  })

  describe('one check per boundary', () => {
    it('reads once for the steps that start together', async () => {
      const test = await setup(`  a: { kind: gate }
  left: { kind: gate, needs: [a] }
  right: { kind: gate, needs: [a] }
`)
      await test.run()
      expect(test.outcomes()).toEqual(['a:eligible', 'left:eligible', 'right:eligible'])
      const [, left, right] = test.saved()?.boundaries ?? []
      expect(left?.at).toBe(right?.at)
      expect(test.reads).toHaveLength(2)
    })

    it('checks each round of a loop', async () => {
      const results = [{ ...OK, status: 'failed' }, OK]
      const test = await setup(
        `  retry:
    kind: loop
    until: check
    max: 2
    on-max: fail
    steps:
      check: { kind: gate }
`,
        { 'retry/check': () => results.shift() },
      )
      expect((await test.run()).run).toBe('done')
      expect(test.saved()?.boundaries).toMatchObject([
        { step: 'retry/check', round: 1 },
        { step: 'retry/check', round: 2 },
      ])
    })

    it('leaves an approval wait alone and checks again at the next step', async () => {
      const answers = [{ ...OK, status: 'needs-decision' }, OK]
      const test = await setup(
        '  a: { kind: gate }\n  ask: { kind: approval }\n  c: { kind: gate }\n',
        {
          ask: () => answers.shift(),
        },
      )
      expect((await test.run()).run).toBe('parked')
      test.tracker.closed = true
      expect((await test.run()).run).toBe('done')
      expect(test.outcomes()).toEqual(['a:eligible', 'ask:eligible', 'c:ineligible'])
      expect(test.reads).toHaveLength(3)
    })

    it('does not check for an empty fan-out, and gives each child its own facts', async () => {
      const text = `  discover: { kind: brainstorm }
  each: { kind: generic, skill: my-skill, each: cards }
  after: { kind: gate }
`
      const go = async (cards: string[]) => {
        const test = await setup(
          text,
          { discover: () => ({ ...OK, cards }) },
          {
            readResultFacts: async () => ({
              root: '627',
              cards: cards.map(id => ({ id, ancestors: ['627'] })),
            }),
          },
        )
        expect((await test.run()).run).toBe('done')
        return test
      }
      const empty = await go([])
      expect(empty.outcomes()).toEqual(['discover:eligible', 'after:eligible'])
      expect(empty.reads).toHaveLength(2)

      const full = await go(['21'])
      expect(full.outcomes()).toEqual(['discover:eligible', 'each:eligible', 'after:eligible'])
      expect(full.outcomes(`${RUNS}/quick-21`)).toEqual(['each:eligible'])
      expect(full.reads).toEqual(['627', '627', '21', '627'])
    })
  })

  it('AC2: records the reassignment that makes the next step skip a held card', async () => {
    const test = await setup(
      '  a: { kind: gate }\n  implement: { kind: implement }\n',
      { a: card => void (card.assignees = ['bob']) },
      { assignCard: async () => 'card held by bob' },
    )
    expect((await test.run()).run).toBe('skipped')
    expect(test.outcomes()).toEqual(['a:eligible', 'implement:ineligible'])
  })

  it('saves nothing for a run held before its first step', async () => {
    const test = await setup(
      '  implement: { kind: implement }\n',
      {},
      { assignCard: async () => 'card held by alice' },
    )
    expect((await test.run()).run).toBe('skipped')
    expect(test.saved()).toBeUndefined()
  })

  it('runs as before without the check, and resumes such a run as unknown', async () => {
    const answers = [{ ...OK, status: 'needs-decision' }, OK]
    const test = await setup(GATES, { b: () => answers.shift() })
    const unchecked: WorkflowHost = { ...test.host }
    delete (unchecked as { eligibility?: unknown }).eligibility
    expect((await test.run(unchecked)).run).toBe('parked')
    expect(test.saved()).toBeUndefined()
    expect((await test.run()).run).toBe('done')
    expect(test.outcomes()).toEqual(['b:unknown', 'c:eligible'])
  })
})
