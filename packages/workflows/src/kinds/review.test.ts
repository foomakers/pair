import { kindByName, settle } from '.'
import { buildMessage, readResult } from '../dispatch'
import { start, type StepLaunch } from '../engine'
import { createMemoryFiles } from '../engine/memory-files'
import { runSteps, type WorkflowHost } from '../host'
import { renderKindReference } from './reference'

// #652 r0-1 — design §3: "`review` returns `status: failed` when it has at least one blocking
// finding, `ok` otherwise." The review kind enforces its own rule and its launch message states it.

const HEAD = 'a'.repeat(40)
const BLOCKING = {
  id: 'F1',
  severity: 'Critical',
  title: 'data loss',
  blocking: true,
  origin: 'new',
}
const fenced = (value: unknown) => `Done.\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
const reviewed = (over: Record<string, unknown>) => ({
  status: 'ok',
  summary: 'reviewed',
  verdict: 'approved',
  reportPath: '.pair/working/reviews/report.md',
  reviewedHead: HEAD,
  findings: [],
  ...over,
})

const CONTRADICTIONS = [
  [
    'changes-requested with a blocking finding',
    { verdict: 'changes-requested', findings: [BLOCKING] },
  ],
  ['approved with a blocking finding', { findings: [BLOCKING] }],
  [
    'a blocking finding after a non-blocking one',
    { findings: [{ ...BLOCKING, id: 'F0', severity: 'Minor', blocking: false }, BLOCKING] },
  ],
  ['changes-requested with no blocking finding', { verdict: 'changes-requested' }],
] as const

describe('review result: `ok` contradicts a blocking finding (r0-1, design §3)', () => {
  it.each(CONTRADICTIONS)('settle does not accept as ok: %s', (_name, over) => {
    expect(settle(kindByName.review, reviewed(over)).status).toBe('failed')
  })

  it.each(CONTRADICTIONS)('readResult does not accept as ok: %s', (_name, over) => {
    expect(readResult(fenced(reviewed(over)), kindByName.review).status).toBe('failed')
  })
})

describe('review result: a failed review carries its outputs (r0-1)', () => {
  // A-2: the rule is on a result the agent returned. A reason of the agent's own does not lift it;
  // only the reasons the host and the validator write (no-result, unsafe-value, invalid-result) do.
  it.each([
    ['verdict', {}],
    ['reviewedHead', {}],
    ['findings', {}],
    ['verdict', { reason: 'blocking-findings' }],
    ['reviewedHead', { reason: 'blocking-findings' }],
    ['findings', { reason: 'blocking-findings' }],
  ] as const)('a failed review without %s (%j) is an invalid result naming it', (missing, over) => {
    const failed = reviewed({
      status: 'failed',
      verdict: 'changes-requested',
      findings: [BLOCKING],
      ...over,
    })
    const rest = Object.fromEntries(Object.entries(failed).filter(([name]) => name !== missing))
    const result = settle(kindByName.review, rest)
    expect(result).toMatchObject({ status: 'failed', reason: 'invalid-result' })
    expect(result.detail).toContain(missing)
  })
})

describe('review launch message states the rule (r0-1)', () => {
  const review: StepLaunch = {
    id: 'review',
    kind: 'review',
    uses: 'pair-process-review',
    with: {},
    inputs: { card: '627', pr: 12, head: HEAD },
  }

  it.each(['slash', 'instruction'] as const)(
    'in the %s style: one line ties a blocking finding to status "failed"',
    style => {
      const message = buildMessage(review, kindByName.review, { style, isSafeText: () => true })
      expect(
        message.split('\n').filter(line => /blocking/i.test(line) && /failed/.test(line)),
      ).not.toEqual([])
    },
  )

  it.each(['slash', 'instruction'] as const)(
    'in the %s style: the line that requires verdict, reviewedHead, findings names status "failed" too',
    style => {
      const message = buildMessage(review, kindByName.review, { style, isSafeText: () => true })
      const required = message
        .split('\n')
        .filter(
          line =>
            /required/i.test(line) &&
            ['verdict', 'reviewedHead', 'findings'].every(name => line.includes(name)),
        )
      expect(required).not.toEqual([])
      expect(required.filter(line => !/failed/.test(line))).toEqual([])
    },
  )
})

describe('kind reference page: the review outputs (r0-1)', () => {
  it('the Outputs line of the review section says they are required of a failed review too', () => {
    const section = renderKindReference()
      .split('\n## ')
      .find(one => one.startsWith('review\n'))
    const outputs = section?.split('\n').filter(line => line.startsWith('- **Outputs**'))
    expect(outputs).toHaveLength(1)
    expect(outputs?.[0]).toMatch(/failed/)
  })
})

describe('runSteps: a review that answers ok with a blocking finding (r0-1)', () => {
  const dir = '/main/.pair/working/runs/quick-627'
  const source = {
    text: 'version: 1\nname: quick\nsteps:\n  implement:\n    kind: implement\n  review:\n    kind: review\n',
    file: 'quick.yaml',
  }
  const implemented = fenced({
    status: 'ok',
    summary: 'PR opened',
    branch: 'feature/US-627-x',
    pr: 12,
    head: HEAD,
  })
  const contradicted = fenced(
    reviewed({ summary: 'changes requested', verdict: 'changes-requested', findings: [BLOCKING] }),
  )

  /** A host whose review agent gives `reviews` in order, one per launch. */
  function hostOf(reviews: string[]) {
    const launched: string[] = []
    const host: WorkflowHost = {
      files: createMemoryFiles(),
      style: 'slash',
      isSafeText: text => !text.includes('`') && !text.includes('\n'),
      launch: async step => {
        launched.push(step.id)
        const final = step.kind === 'review' ? reviews.shift() : implemented
        return final === undefined
          ? {
              fault: {
                kind: 'no-result',
                detail: 'no final message',
                exitCode: 0,
                signal: null,
                elapsedMs: 5,
                stderrTail: [],
              },
            }
          : { final }
      },
      report: () => undefined,
    }
    return { host, launched }
  }

  const reviewRecord = (host: WorkflowHost) =>
    (
      JSON.parse(host.files.readFileSync(`${dir}/state.json`)) as {
        steps: Record<string, { state: string; reason?: string; outputs?: unknown }>
      }
    ).steps['review']
  const reviewState = (host: WorkflowHost) => reviewRecord(host)?.state

  it('ends the run failed at the review step, which is not recorded ok', async () => {
    const { host } = hostOf([contradicted])
    await start({ files: host.files, dir }, source, { card: '627' })

    const outcome = await runSteps(host, dir)

    expect(outcome.run).toBe('failed')
    expect(reviewState(host)).toBe('failed')
  })

  it('records why, and keeps what the review found (A-3)', async () => {
    const { host } = hostOf([contradicted])
    await start({ files: host.files, dir }, source, { card: '627' })

    const outcome = await runSteps(host, dir)

    const kept = { verdict: 'changes-requested', reviewedHead: HEAD, findings: [BLOCKING] }
    expect(outcome.last).toMatchObject({
      step: 'review',
      state: 'failed',
      reason: 'invalid-result',
    })
    expect(reviewRecord(host)).toMatchObject({ reason: 'invalid-result', outputs: kept })
    expect(JSON.parse(host.files.readFileSync(`${dir}/steps/review/result.json`))).toMatchObject({
      status: 'failed',
      reason: 'invalid-result',
      ...kept,
    })
  })

  it('runs the review again on the next launch, and an approved review then ends the run done', async () => {
    const { host, launched } = hostOf([contradicted, fenced(reviewed({}))])
    await start({ files: host.files, dir }, source, { card: '627' })
    await runSteps(host, dir)
    await start({ files: host.files, dir }, source, { card: '627' })

    const outcome = await runSteps(host, dir)

    expect(launched).toEqual(['implement', 'review', 'review'])
    expect(outcome.run).toBe('done')
    expect(reviewState(host)).toBe('ok')
  })
})

describe('review-blocking-controls', () => {
  // #652 r0-1 — controls: what the review rule of design §3 must leave as it is.

  const HEAD = 'a'.repeat(40)
  const BLOCKING = {
    id: 'F1',
    severity: 'Critical',
    title: 'data loss',
    blocking: true,
    origin: 'new',
  }
  const NOTE = { id: 'F2', severity: 'Minor', title: 'a typo', blocking: false, origin: 'new' }
  const approved = {
    status: 'ok',
    summary: 'approved',
    verdict: 'approved',
    reportPath: '.pair/working/reviews/report.md',
    reviewedHead: HEAD,
  }
  const changes = { ...approved, summary: 'reviewed', verdict: 'changes-requested' }
  const PARKED = {
    ...changes,
    status: 'needs-decision',
    summary: 'a person decides',
    findings: [BLOCKING],
  }
  const fenced = (value: unknown) => `Done.\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``

  describe('review result: what stays as returned (r0-1 controls, design §3)', () => {
    it.each([
      ['ok, approved, no finding', { ...approved, findings: [] }],
      ['ok, approved, non-blocking findings only', { ...approved, findings: [NOTE] }],
      [
        'failed, changes-requested, with its blocking finding',
        {
          status: 'failed',
          summary: 'one blocking finding',
          verdict: 'changes-requested',
          reportPath: '.pair/working/reviews/report.md',
          reviewedHead: HEAD,
          findings: [NOTE, BLOCKING],
        },
      ],
      ['needs-decision, with no output', { status: 'needs-decision', summary: 'the head moved' }],
      ['needs-decision, with its verdict and a blocking finding', PARKED],
      [
        'failed, approved, no blocking finding, complete (A-4)',
        { ...approved, status: 'failed', summary: 'could not finish', findings: [NOTE] },
      ],
    ])('%s', (_name, value) => {
      expect(settle(kindByName.review, value)).toEqual(value)
    })

    it('an ok review without its outputs stays an invalid result', () => {
      expect(settle(kindByName.review, { status: 'ok', summary: 'approved' })).toMatchObject({
        status: 'failed',
        reason: 'invalid-result',
      })
    })
  })

  describe('review result: a failure the agent did not return (r0-1 controls, A-2)', () => {
    it.each([
      { status: 'failed', reason: 'no-result', summary: 'the agent ended without a final message' },
      { status: 'failed', reason: 'unsafe-value', summary: 'unsafe-value: "x" cannot be handed' },
      {
        status: 'failed',
        reason: 'invalid-result',
        summary: 'the final message carries no review result',
        detail: 'no fenced json block in the final message',
      },
    ])('settle keeps %j as it is, with no review output', value => {
      expect(settle(kindByName.review, value)).toEqual(value)
    })

    const failed = { ...changes, status: 'failed', findings: [BLOCKING] }
    const without = (name: string) =>
      Object.fromEntries(Object.entries(failed).filter(([field]) => field !== name))

    it.each([
      ['ok, changes-requested, a blocking finding', { ...changes, findings: [BLOCKING] }],
      ['ok, approved, a blocking finding', { ...approved, findings: [BLOCKING] }],
      [
        'ok, a blocking finding after a non-blocking one',
        { ...approved, findings: [NOTE, BLOCKING] },
      ],
      ['ok, changes-requested, no blocking finding', { ...changes, findings: [] }],
      ['failed without verdict', without('verdict')],
      ['failed without reviewedHead', without('reviewedHead')],
      ['failed without findings', without('findings')],
    ])('settling twice is settling once: %s', (_name, value) => {
      const once = settle(kindByName.review, value)
      expect(settle(kindByName.review, once)).toEqual(once)
    })
  })

  describe('runSteps: the review step ends without a review (r0-1 controls)', () => {
    const dir = '/main/.pair/working/runs/quick-627'
    const source = {
      text: 'version: 1\nname: quick\nsteps:\n  implement:\n    kind: implement\n  review:\n    kind: review\n',
      file: 'quick.yaml',
    }
    const implemented = fenced({
      status: 'ok',
      summary: 'PR opened',
      branch: 'feature/US-627-x',
      pr: 12,
      head: HEAD,
    })

    /** A quick run whose review agent ends with `review`, on a host with that safety check. */
    async function run(review: string | undefined, isSafeText = (_text: string) => true) {
      const launched: string[] = []
      const host: WorkflowHost = {
        files: createMemoryFiles(),
        style: 'slash',
        isSafeText,
        launch: async step => {
          launched.push(step.id)
          const final = step.kind === 'review' ? review : implemented
          return final === undefined
            ? {
                fault: {
                  kind: 'no-result',
                  detail: 'no final message',
                  exitCode: 0,
                  signal: null,
                  elapsedMs: 5,
                  stderrTail: [],
                },
              }
            : { final }
        },
      }
      await start({ files: host.files, dir }, source, { card: '627' })
      const outcome = await runSteps(host, dir)
      const state = JSON.parse(host.files.readFileSync(`${dir}/state.json`)) as {
        steps: Record<string, unknown>
      }
      return { outcome, launched, recorded: state.steps['review'] }
    }

    it('an agent that died or timed out: no-result, as the host wrote it', async () => {
      const { outcome, recorded } = await run(undefined)

      expect(outcome.run).toBe('failed')
      expect(outcome.last).toMatchObject({ step: 'review', state: 'failed', reason: 'no-result' })
      expect(recorded).toMatchObject({ state: 'failed', reason: 'no-result' })
    })

    it('a final message with no fenced json block: invalid-result, with that detail', async () => {
      const detail = 'no fenced json block in the final message'

      const { outcome, recorded } = await run('All done.')

      expect(outcome.last).toMatchObject({ step: 'review', reason: 'invalid-result', detail })
      expect(recorded).toMatchObject({ state: 'failed', reason: 'invalid-result', detail })
    })

    it('an input the host will not hand to an agent: unsafe-value, the review is not launched', async () => {
      const { outcome, launched, recorded } = await run(undefined, text => text !== HEAD)

      expect(launched).toEqual(['implement'])
      expect(outcome.last).toMatchObject({
        step: 'review',
        state: 'failed',
        reason: 'unsafe-value',
      })
      expect(recorded).toMatchObject({ state: 'failed', reason: 'unsafe-value' })
    })

    it('a review that needs a person, with a blocking finding: the run is parked, not failed', async () => {
      const { outcome, recorded } = await run(fenced(PARKED))

      expect(outcome.run).toBe('parked')
      expect(recorded).toMatchObject({ state: 'needs-decision' })
    })
  })

  describe('the review rule belongs to the review kind (r0-1 controls)', () => {
    it.each([
      ['implement', { status: 'failed', summary: 'gate red', reason: 'quality-gate' }],
      ['generic', { status: 'failed', summary: 'no' }],
      ['generic', { status: 'ok', summary: 'done', findings: [BLOCKING] }],
    ] as const)('%s keeps %j as returned', (kind, value) => {
      expect(settle(kindByName[kind], value)).toEqual(value)
    })

    const STEPS: Record<'implement' | 'generic', StepLaunch> = {
      implement: {
        id: 'implement',
        kind: 'implement',
        uses: 'pair-process-implement',
        with: {},
        inputs: { card: '627' },
      },
      generic: {
        id: 'notify',
        kind: 'generic',
        uses: 'my-skill',
        with: {},
        inputs: { card: '627' },
      },
    }
    const messageOf = (kind: 'implement' | 'generic', style: 'slash' | 'instruction') =>
      buildMessage(STEPS[kind], kindByName[kind], { style, isSafeText: () => true }).split('\n')

    it.each([
      ['implement', 'slash'],
      ['implement', 'instruction'],
      ['generic', 'slash'],
      ['generic', 'instruction'],
    ] as const)('the %s launch message does not state it (%s style)', (kind, style) => {
      expect(
        messageOf(kind, style).filter(line => /blocking/i.test(line) && /failed/.test(line)),
      ).toEqual([])
    })

    it.each(['slash', 'instruction'] as const)(
      'the implement message still requires its outputs of an ok step only (%s style)',
      style => {
        expect(messageOf('implement', style)).toContain(
          'Required when status is "ok": branch, pr, head.',
        )
      },
    )

    it.each(['slash', 'instruction'] as const)(
      'the generic message requires no output (%s style)',
      style => {
        expect(messageOf('generic', style).filter(line => /required/i.test(line))).toEqual([])
      },
    )

    it.each([
      ['implement', '- **Outputs**, required when `status` is `ok`'],
      ['generic', '- **Outputs**'],
    ])('the %s section of the kind reference keeps its Outputs line', (kind, heading) => {
      const section = renderKindReference()
        .split('\n## ')
        .find(one => one.startsWith(`${kind}\n`))
      expect(section?.split('\n')).toContain(heading)
      if (kind === 'generic')
        expect(section?.split('\n')).toContain('  - `result`: `string`, optional')
    })
  })
})
