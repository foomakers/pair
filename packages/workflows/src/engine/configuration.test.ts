import { frozenConfiguration, hashOf, next, record, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'

const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
    with:
      gates: [quality-gate]
  review:
    kind: review
`
const SOURCE = { text: QUICK, file: 'workflows/quick.yaml' }
const DIR = '/main/.pair/working/runs/quick-627'
const HEAD = 'a'.repeat(40)
const IMPLEMENTED = {
  status: 'ok',
  summary: 'PR opened',
  branch: 'feature/US-627-x',
  pr: 12,
  head: HEAD,
}

function open(): RunDirectory & { files: ReturnType<typeof createMemoryFiles> } {
  return { files: createMemoryFiles(), dir: DIR }
}
const stateOf = (run: RunDirectory) =>
  JSON.parse(run.files.readFileSync(`${DIR}/state.json`)) as {
    steps: Record<string, { state: string }>
  }
const statesOf = (run: RunDirectory) =>
  Object.fromEntries(Object.entries(stateOf(run).steps).map(([id, step]) => [id, step.state]))

describe('engine: frozen configuration (#672 AC-7)', () => {
  const A = { text: 'name: a\n', override: { aliases: {} } }
  const B = { text: 'name: b\n' }
  const read = (run: RunDirectory) => stateOf(run) as { configuration?: unknown }

  it('freezes the copy and records the override in state.json', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627', configuration: A })
    expect(frozenConfiguration(run)).toBe(A.text)
    expect(read(run).configuration).toEqual({ hash: hashOf(A.text), override: A.override })
  })

  it('a resume keeps the copy and reports a changed source', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627', configuration: A })
    const resumed = await start(run, SOURCE, { card: '627', configuration: B })
    expect(frozenConfiguration(run)).toBe(A.text)
    expect(resumed.warnings.join()).toContain('configuration changed')
  })

  it('--reconfigure replaces the copy and leaves ok steps ok', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627', configuration: A })
    await next(run)
    await record(run, 'implement', IMPLEMENTED)
    const resumed = await start(run, SOURCE, { card: '627', configuration: B, reconfigure: true })
    expect(resumed.warnings).toEqual([])
    expect(frozenConfiguration(run)).toBe(B.text)
    expect(read(run).configuration).toEqual({ hash: hashOf(B.text) })
    expect(statesOf(run)).toEqual({ implement: 'ok', review: 'pending' })
  })

  it('a run started without a configuration keeps none, and its resume says one now applies', async () => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    const resumed = await start(run, SOURCE, { card: '627', configuration: A })
    expect(frozenConfiguration(run)).toBeUndefined()
    expect(resumed.warnings.join()).toContain('started with no configuration')
  })
})
