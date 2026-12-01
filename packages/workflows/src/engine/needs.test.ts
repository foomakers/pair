import { next, record, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'

const FAN = `version: 1
name: fan
steps:
  implement:
    kind: implement
  review-a:
    kind: review
    needs: [implement]
  review-b:
    kind: review
    needs: [implement]
  fix:
    kind: fix
    needs: [review-a, review-b]
`
const SOURCE = { text: FAN, file: 'workflows/fan.yaml' }
const DIR = '/main/.pair/working/runs/fan-705'
const HEAD = 'a'.repeat(40)
const IMPLEMENTED = {
  status: 'ok',
  summary: 'PR opened',
  branch: 'feature/US-705-x',
  pr: 12,
  head: HEAD,
}
const reviewed = (finding: string) => ({
  status: 'ok',
  summary: 'reviewed',
  verdict: 'approved',
  reportPath: '.pair/working/reviews/report.md',
  reviewedHead: HEAD,
  findings: [{ id: finding, severity: 'Minor', title: 'note', blocking: false, origin: 'new' }],
})

async function open(): Promise<RunDirectory> {
  const run = { files: createMemoryFiles(), dir: DIR }
  await start(run, SOURCE, { card: '705' })
  return run
}
const stateOf = (run: RunDirectory) =>
  JSON.parse(run.files.readFileSync(`${DIR}/state.json`)) as {
    steps: Record<string, { state: string }>
  }
const idsOf = (launches: readonly { id: string }[]) => launches.map(launch => launch.id)

describe('#705 AC-2 next returns every ready step', () => {
  it('returns both reviewers once implement settles, each written running', async () => {
    const run = await open()
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    const launched = await next(run)
    expect(idsOf(launched.ready)).toEqual(['review-a', 'review-b'])
    expect(stateOf(run).steps).toMatchObject({
      'review-a': { state: 'running' },
      'review-b': { state: 'running' },
      fix: { state: 'pending' },
    })
  })

  it('does not return a step already in flight in this process', async () => {
    const run = await open()
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    const launched = await next(run, undefined, [], { inFlight: new Set(['review-a']) })
    expect(idsOf(launched.ready)).toEqual(['review-b'])
  })

  it('holds the join until every needed step settles', async () => {
    const run = await open()
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'review-a', reviewed('a1'))
    const waiting = await next(run, undefined, [], { inFlight: new Set(['review-b']) })
    expect(waiting).toMatchObject({ ready: [], run: 'running' })
    await record(run, 'review-b', reviewed('b1'))
    expect(idsOf((await next(run)).ready)).toEqual(['fix'])
  })
})

describe('#705 AC-4 a stop ends the run after siblings finish', () => {
  it('launches nothing new and ends failed once the sibling is recorded', async () => {
    const run = await open()
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'review-a', { status: 'failed', summary: 'broke', reason: 'invalid-result' })
    expect(await next(run, undefined, [], { inFlight: new Set(['review-b']) })).toMatchObject({
      ready: [],
      run: 'running',
    })
    await record(run, 'review-b', reviewed('b1'))
    expect(await next(run)).toMatchObject({ ready: [], run: 'failed' })
  })
})

describe('#705 AC-5 a step receives the outputs of the steps it needs', () => {
  it('concatenates findings of unordered reviewers, each id prefixed by its step', async () => {
    const run = await open()
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'review-a', reviewed('x'))
    await record(run, 'review-b', reviewed('x'))
    const [fix] = (await next(run)).ready
    expect(fix?.inputs['findings']).toEqual([
      expect.objectContaining({ id: 'review-a/x' }),
      expect.objectContaining({ id: 'review-b/x' }),
    ])
    expect(fix?.inputs).toMatchObject({ pr: 12, head: HEAD })
  })
})

describe('#705 AC-6 an interrupted parallel step launches again', () => {
  it('relaunches every step left running, and only those', async () => {
    const run = await open()
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    await next(run)
    await record(run, 'review-a', reviewed('a1'))
    expect(idsOf((await next(run)).ready)).toEqual(['review-b'])
  })
})
