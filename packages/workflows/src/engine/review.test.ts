import { next, record, requireState, start, type RunDirectory } from '.'
import { buildMessage, checkAgentResult } from '../dispatch'
import { kindByName, settle } from '../kinds'
import { createMemoryFiles } from './memory-files'
import { runGate, type FactReader } from '../checks'

const DIR = '/main/.pair/working/runs/quick-627'
const HEAD = 'a'.repeat(40)
const IMPLEMENTED = {
  status: 'ok',
  summary: 'PR opened',
  branch: 'feature/US-627-x',
  pr: 12,
  head: HEAD,
}
const REVIEWED = {
  status: 'ok',
  summary: 'approved',
  verdict: 'approved',
  reportPath: '.pair/working/reviews/report.md',
  reviewedHead: HEAD,
  findings: [],
}

function open(): RunDirectory & { files: ReturnType<typeof createMemoryFiles> } {
  return { files: createMemoryFiles(), dir: DIR }
}

it('keeps the replacement head through a review/fix replay (#726)', async () => {
  const source = {
    file: 'delivery.yaml',
    text: `version: 1
name: delivery
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 2
    on-max: escalate
    steps:
      review: { kind: review }
      fix: { kind: fix }
  gate: { kind: gate, with: { checks: [head-unchanged] } }
`,
  }
  const run = open()
  await start(run, source, { card: '627' })
  await next(run)
  await record(run, 'implement', IMPLEMENTED)
  await next(run)
  await record(run, 'rounds/review', REVIEWED)
  await next(run)
  await record(run, 'gate', { status: 'failed', summary: 'Head moved', reason: 'head-changed' })

  const replacement = 'b'.repeat(40)
  const repaired = 'c'.repeat(40)
  await start(run, source, {
    card: '627',
    replay: { from: 'rounds', inputs: { head: replacement } },
  })
  expect((await next(run)).ready[0]).toMatchObject({
    id: 'rounds/review',
    round: 1,
    inputs: { head: replacement },
  })
  await record(run, 'rounds/review', {
    ...REVIEWED,
    status: 'failed',
    verdict: 'changes-requested',
    reportPath: '.pair/working/reviews/report.md',
    reviewedHead: replacement,
    findings: [{ id: 'F1', severity: 'Major', title: 'Regression', blocking: true, origin: 'new' }],
  })
  await start(run, source, { card: '627' })
  expect((await next(run)).ready[0]).toMatchObject({
    id: 'rounds/fix',
    round: 1,
    inputs: { head: replacement, findings: [{ id: 'F1' }] },
  })
  await record(run, 'rounds/fix', {
    status: 'ok',
    summary: 'Fixed',
    head: repaired,
    resolutions: [],
  })
  expect((await next(run)).ready[0]).toMatchObject({
    id: 'rounds/review',
    round: 2,
    inputs: { head: repaired },
  })
  await record(run, 'rounds/review', { ...REVIEWED, reviewedHead: repaired })
  expect((await next(run)).ready[0]).toMatchObject({
    id: 'gate',
    inputs: { reviewedHead: repaired },
  })
})

describe('#700 AC-3 review finding origin', () => {
  const finding = { id: 'a', severity: 'Minor', title: 'note', blocking: false }

  it.each(['new', 'carried'])('accepts origin %s', origin => {
    expect(
      settle(kindByName.review, { ...REVIEWED, findings: [{ ...finding, origin }] }).status,
    ).toBe('ok')
  })

  it.each([undefined, 'resolved'])('rejects invalid origin %s', origin => {
    expect(
      settle(kindByName.review, { ...REVIEWED, findings: [{ ...finding, origin }] }),
    ).toMatchObject({
      status: 'failed',
      reason: 'invalid-result',
    })
  })
})

describe('alignment-dispatch', () => {
  // #752 AC3/AC4: the dispatched skill must return a routeable result; failures stop the run.
  const source = {
    file: 'alignment.yaml',
    text: `version: 1
name: alignment
steps:
  align: { kind: generic, skill: pair-capability-align-pr }
  revalidate:
    kind: generic
    skill: check
    when: { output: align.result, is: [updated] }
`,
  }

  describe('alignment dispatch envelope (#752)', () => {
    it.each([
      ['updated', 'ok', ['revalidate']],
      ['unchanged', 'ok', []],
      ['conflict', 'failed', []],
      ['error', 'failed', []],
    ])('accepts and routes %s through the dispatched result', async (outcome, status, ready) => {
      const run: RunDirectory = { files: createMemoryFiles(), dir: '/runs/752-dispatch' }
      await start(run, source, { card: '752' })
      const launch = (await next(run)).ready[0]!
      const message = buildMessage(launch, kindByName.generic, {
        style: 'instruction',
        isSafeText: () => true,
      })
      expect(message).toContain('pair-capability-align-pr')
      const final = `\`\`\`json\n${JSON.stringify({ status, summary: outcome, result: outcome })}\n\`\`\``
      const checked = checkAgentResult(final, kindByName.generic)
      expect(checked.valid).toBe(true)
      await record(run, 'align', checked.result, final)
      const after = await next(run)
      expect(after.ready.map(step => step.id)).toEqual(ready)
      if (status === 'failed') expect(after.run).not.toBe('running')
      if (outcome === 'unchanged')
        expect(after.skipped).toMatchObject([{ id: 'revalidate', kind: 'generic' }])
    })
  })
})

describe('#924 AC2, AC4, AC7 — opt-in conflict resolution', () => {
  const paths = ['src/one.ts', 'src/two.ts']
  const conflict = {
    status: 'failed',
    summary: 'Conflict',
    result: 'conflict',
    handoff: JSON.stringify({ status: 'conflict', paths }),
  }

  async function delivery(max?: number) {
    const run = open()
    const text = `version: 1
name: delivery
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 2
    on-max: fail
    steps:
      review: { kind: review }
  approval: { kind: approval }
  gate: { kind: gate, with: { checks: [head-unchanged, base-current] } }
  align:
    kind: generic
    skill: pair-capability-align-pr
    when: { output: gate.result, is: [update-required] }
    return: { step: rounds, max: 1, on-max: fail, unchanged: gate }
    escalate: { failed: stop }
  resolve:
    kind: generic
    skill: pair-capability-resolve-conflicts
    when: { output: align.result, is: [conflict] }
    return: { step: rounds, on-max: escalate${max === undefined ? '' : `, max: ${max}`} }
  merge: { kind: merge }
`
    await start(run, { file: 'delivery.yaml', text }, { card: '924' })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    return run
  }

  async function staleBase(run: RunDirectory, head: string) {
    expect((await next(run)).ready[0]).toMatchObject({ kind: 'review', inputs: { head } })
    await record(run, 'rounds/review', { ...REVIEWED, reviewedHead: head })
    expect((await next(run)).ready[0]).toMatchObject({
      kind: 'approval',
      inputs: { reviewedHead: head },
    })
    await record(run, 'approval', {
      status: 'ok',
      summary: 'Approved',
      approvedHead: head,
      approvedBy: 'maintainer',
      approvedPr: 12,
    })
    expect((await next(run)).ready[0]).toMatchObject({
      kind: 'gate',
      inputs: { reviewedHead: head },
    })
    await record(run, 'gate', {
      status: 'ok',
      summary: 'Stale base',
      result: 'update-required',
      gatedHead: head,
    })
    expect((await next(run)).ready[0]?.id).toBe('align')
  }

  it.each([
    { max: undefined, limit: 2 },
    { max: 3, limit: 3 },
  ])('rechecks each head and parks after $limit resolutions (max=$max)', async ({ max, limit }) => {
    const run = await delivery(max)
    let head = HEAD
    for (let attempt = 1; attempt <= limit; attempt++) {
      await staleBase(run, head)
      await record(run, 'align', conflict)
      expect((await next(run)).ready[0]?.uses).toBe('pair-capability-resolve-conflicts')
      const newHead = String(attempt).repeat(40)
      await record(run, 'resolve', {
        status: 'ok',
        summary: 'Published',
        result: 'updated',
        handoff: JSON.stringify({
          status: 'updated',
          oldHead: head,
          newHead,
          baseSha: 'b'.repeat(40),
          paths,
        }),
      })
      const { latest } = requireState(run)
      for (const key of [
        'verdict',
        'reportPath',
        'reviewedHead',
        'gatedHead',
        'approvedHead',
        'approvedBy',
        'approvedPr',
      ])
        expect(latest).not.toHaveProperty(key)
      head = newHead
    }
    await staleBase(run, head)
    await record(run, 'align', conflict)
    expect(await next(run)).toMatchObject({ ready: [], run: 'parked' })
  })

  it('stops on alignment errors even with a resolution route', async () => {
    const run = await delivery(2)
    await staleBase(run, HEAD)
    await record(run, 'align', {
      status: 'failed',
      summary: 'Fetch failed',
      result: 'error',
      handoff: JSON.stringify({ status: 'error', reason: 'fetch' }),
    })
    expect(await next(run)).toMatchObject({ ready: [], run: 'failed' })
  })
})

describe('base-update-route', () => {
  const workflow = {
    file: 'delivery.yaml',
    text: `version: 1
name: delivery
steps:
  gate: { kind: gate }
  align:
    kind: generic
    skill: align
    when: { output: gate.result, is: [update-required] }
  approve: { kind: approval }
`,
  }
  const facts = (over: Partial<FactReader> = {}): FactReader => ({
    ci: async () => 'green',
    head: async () => 'h1',
    reviewedHead: async () => 'h1',
    reviewApproved: async () => true,
    openPrerequisites: async () => [],
    baseUpdate: async () => 'current',
    ...over,
  })

  async function route(over: Partial<FactReader>) {
    const run: RunDirectory = { files: createMemoryFiles(), dir: '/runs/752' }
    await start(run, workflow, { card: '752' })
    await next(run)
    const result = await runGate(
      { checks: ['head-unchanged', 'ci-green', 'base-current'] },
      { registry: {}, run: async () => ({ code: 0, output: '' }), facts: facts(over) },
    )
    await record(run, 'gate', result)
    return { result, after: await next(run) }
  }

  describe('gate alignment route (#752 AC2)', () => {
    it('routes a required update to alignment', async () => {
      const { result, after } = await route({ baseUpdate: async () => 'required' })
      expect(result).toMatchObject({ status: 'ok', result: 'update-required' })
      expect(after.ready.map(step => step.id)).toEqual(['align'])
    })

    it('returns current explicitly', async () => {
      const { result } = await route({ baseUpdate: async () => 'current' })
      expect(result).toMatchObject({ status: 'ok', result: 'current' })
    })

    it('advances to approval when current', async () => {
      const { after } = await route({ baseUpdate: async () => 'current' })
      expect(after.skipped).toMatchObject([{ id: 'align', kind: 'generic' }])
      expect(after.ready.map(step => step.id)).toEqual(['approve'])
    })

    it.each([
      ['head moved', { head: async () => 'h2' }, 'failed', 'head-changed'],
      ['CI failed', { ci: async () => 'red' as const }, 'failed', 'ci-red'],
      [
        'policy unreadable',
        {
          baseUpdate: async (): Promise<'required'> => {
            throw new Error('unreadable')
          },
        },
        'blocked',
        'fact-unreadable',
      ],
    ])('%s stops before alignment', async (_label, over, status, reason) => {
      const { result, after } = await route({ baseUpdate: async () => 'required', ...over })
      expect(result).toMatchObject({ status, reason })
      expect(after.ready).toEqual([])
      expect(after.run).not.toBe('running')
    })
  })
})
