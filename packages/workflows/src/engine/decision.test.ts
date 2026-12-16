import { expand, expandedWorkflowSource } from '../expand'
import { next, recordFault, record, start, type RunDirectory } from '.'
import { decisionFor, formatDecision, skipReason, type WhenDecision } from './decision'
import { createMemoryFiles } from './memory-files'

const DIR = '/main/.pair/working/runs/quick-845'
const H = 'a'.repeat(40)
const implemented = (branch = 'b') => ({ status: 'ok', summary: 'x', branch, pr: 1, head: H })
const reviewed = (verdict: string) => ({
  status: 'ok',
  summary: 'x',
  verdict,
  reportPath: '.pair/working/reviews/report.md',
  reviewedHead: H,
  findings: [],
})
const open = (): RunDirectory => ({ files: createMemoryFiles(), dir: DIR })
const decisions = (run: RunDirectory) =>
  (JSON.parse(run.files.readFileSync(`${DIR}/state.json`)).decisions ?? {}) as Record<
    string,
    WhenDecision[]
  >
const labels =
  (...l: string[]) =>
  async () => ({ labels: l })

const FLAT = `version: 1
name: quick
steps:
  implement: { kind: implement }
  review: { kind: review, on-failed: continue }
  fix:
    kind: fix
    when: { output: review.verdict, is: [changes-requested] }
  merge:
    kind: generic
    when: { all: [{ output: review.verdict, is: [approved] }, { has: [risk:red] }] }
`

describe('when decisions (#845)', () => {
  it('records false and unknown apart, with producer, field, value or missing reason (AC-1, AC-2, AC-3)', async () => {
    const run = open()
    await start(run, { text: FLAT, file: 'workflows/quick.yaml' }, { card: '845' })
    await next(run)
    await record(run, 'implement', implemented())
    await next(run)
    await record(run, 'review', reviewed('approved'))
    const after = await next(run, labels())
    const { fix, merge } = decisions(run)
    expect(fix?.[0]).toMatchObject({
      outcome: 'false',
      attempt: 1,
      tree: {
        result: 'false',
        output: { producer: 'review', field: 'verdict', value: 'approved' },
      },
    })
    expect(merge?.[0]?.outcome).toBe('false')
    expect(after.skipped?.map(one => one.decision?.outcome)).toEqual(['false', 'false'])
    expect(skipReason(fix![0]!)).toContain('when false')
  })

  it('a producer that returned nothing is unknown, with the reason (AC-2)', async () => {
    const run = open()
    await start(run, { text: FLAT, file: 'workflows/quick.yaml' }, { card: '845' })
    await next(run)
    await record(run, 'implement', implemented())
    await next(run)
    await record(run, 'review', { status: 'failed', summary: 'crashed', reason: 'crash' })
    await next(run, labels())
    const leaf = decisions(run).fix?.[0]
    expect(leaf?.outcome).toBe('unknown')
    expect(leaf?.tree.output).toEqual({
      producer: 'review',
      field: 'verdict',
      missing: 'field absent',
    })
    expect(formatDecision(leaf!)).toContain('unknown')
  })

  it('records a true decision for a step that runs, and does not recompute it on relaunch (AC-1, AC-7)', async () => {
    const run = open()
    await start(run, { text: FLAT, file: 'workflows/quick.yaml' }, { card: '845' })
    await next(run)
    await record(run, 'implement', implemented())
    await next(run)
    await record(run, 'review', {
      ...reviewed('changes-requested'),
      status: 'failed',
      reason: 'blocking',
    })
    const first = await next(run, labels())
    expect(first.ready.map(one => one.id)).toEqual(['fix'])
    const before = decisions(run).fix
    expect(before?.[0]?.outcome).toBe('true')
    // Interrupted launch, then resumed: the step relaunches, the stored decision stands.
    const again = await next(run, labels())
    expect(again.ready.map(one => one.id)).toEqual(['fix'])
    expect(decisions(run).fix).toEqual(before)
  })

  it('keeps each retry attempt decision in order (AC-6)', async () => {
    const run = open()
    await start(
      run,
      {
        text: FLAT.replace('kind: fix\n', 'kind: fix\n    retries: 1\n'),
        file: 'workflows/quick.yaml',
      },
      { card: '845' },
    )
    await next(run)
    await record(run, 'implement', implemented())
    await next(run)
    await record(run, 'review', {
      ...reviewed('changes-requested'),
      status: 'failed',
      reason: 'blocking',
    })
    const fix = (await next(run, labels())).ready[0]!
    await recordFault(run, fix, {
      kind: 'crash',
      detail: 'x',
      exitCode: 1,
      signal: null,
      elapsedMs: 1,
      stderrTail: [],
    })
    const retry = await next(run, labels())
    expect(retry.ready.map(one => one.id)).toEqual(['fix'])
    expect(decisions(run).fix?.map(one => [one.attempt, one.outcome])).toEqual([
      [1, 'true'],
      [2, 'true'],
    ])
  })

  it('names the include and its deciding condition on every skipped member (AC-3)', async () => {
    const shared = {
      file: 'shared.yaml',
      text: 'version: 1\nname: shared\nsteps:\n  first: { kind: generic, skill: x }\n  second: { kind: generic, skill: x, needs: [first] }\n',
    }
    const root = {
      file: 'root.yaml',
      text: 'version: 1\nname: root\nsteps:\n  g: { uses: shared, when: { has: [off] } }\n',
    }
    const expanded = expand(root, () => shared)
    const run = open()
    await start(run, expandedWorkflowSource(expanded.workflow!, root), { card: '845' })
    const result = await next(run, labels('on'))
    expect(result.skipped?.map(one => one.id)).toEqual(['g', 'g/first', 'g/second'])
    const state = JSON.parse(run.files.readFileSync(`${DIR}/state.json`))
    expect(decisions(run)['g']).toHaveLength(1)
    expect(decisions(run)['g/first']).toBeUndefined()
    expect(state.steps['g/first'].reason).toBe(
      `include g did not match: ${skipReason(decisions(run)['g']![0]!)}`,
    )
    expect(state.steps['g/second'].reason).toContain('when false')
  })

  it('keeps a decision per loop round (AC-5)', async () => {
    const LOOP = `version: 1
name: quick
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 3
    on-max: fail
    steps:
      review: { kind: review }
      fix:
        kind: fix
        when: { has: [risk:red] }
`
    const run = open()
    await start(run, { text: LOOP, file: 'workflows/quick.yaml' }, { card: '845' })
    await next(run)
    await record(run, 'implement', implemented())
    for (let round = 0; round < 2; round++) {
      await next(run)
      await record(run, 'rounds/review', {
        ...reviewed('changes-requested'),
        status: 'failed',
        reason: 'blocking',
      })
      await next(run, labels())
    }
    const rounds = decisions(run)['rounds/fix']
    expect(rounds).toHaveLength(2)
    expect(new Set(rounds?.map(one => one.round)).size).toBe(2)
    expect(decisionFor(decisions(run), 'rounds/fix', rounds![0]!.round, 1)).toBeDefined()
  })

  it('records declared scalars only: strings cut at 80 characters, non-scalars never (AC-9)', async () => {
    const LONG = `version: 1
name: quick
steps:
  implement: { kind: implement }
  fix:
    kind: fix
    when: { output: implement.branch, is: [other] }
`
    const run = open()
    await start(run, { text: LONG, file: 'workflows/quick.yaml' }, { card: '845' })
    await next(run)
    await record(run, 'implement', implemented('x'.repeat(100)))
    await next(run, labels())
    const value = decisions(run).fix?.[0]?.tree.output?.value as string
    expect(value).toBe('x'.repeat(80) + '…')
  })
})
