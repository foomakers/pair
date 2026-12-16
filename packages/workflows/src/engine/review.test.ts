import { next, record, start, type RunDirectory } from '.'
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
