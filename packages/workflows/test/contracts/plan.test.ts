import { next, openFanoutRun, record, start, type RunDirectory } from '../../src/engine'
import { type StepLaunch } from '../../src/engine/types'
import { type Workflow } from '../../src/grammar'
import { validate } from '../../src/validate'
import { frozenWorkflow, hashOf } from '../../src/engine/store'
import { createMemoryFiles } from '../../src/engine/memory-files'

const DIR = '/main/.pair/working/runs/quick-627'
const HEAD = 'a'.repeat(40)
const IMPLEMENTED = { status: 'ok', summary: 'PR opened', branch: 'b', pr: 12, head: HEAD }
const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
  review:
    kind: review
`
/** A plan built without any syntax: the boundary between authoring and execution. */
const PLAN: Workflow = {
  version: 1,
  name: 'quick',
  file: 'plan.ts',
  lines: {},
  steps: [
    { id: 'implement', kind: 'implement' },
    { id: 'review', kind: 'review' },
  ],
}
const open = (plan?: Workflow): RunDirectory => ({
  files: createMemoryFiles(),
  dir: DIR,
  ...(plan && { plan }),
})
const ready = async (run: RunDirectory) => {
  const out = await next(run)
  return out.run === 'running' ? out.ready.map(step => step.id) : out.run
}

describe('the plan boundary (AC1, AC6, AC7)', () => {
  it('schedules and records a literal plan whose source text is not YAML (AC1)', async () => {
    const run = open(PLAN)
    await start(run, { text: 'not: [yaml', file: 'plan.ts' }, { card: '627' })
    expect(await ready(run)).toEqual(['implement'])
    await record(run, 'implement', IMPLEMENTED, 'done')
    expect(await ready(run)).toEqual(['review'])
  })

  it('hands the CLI, session and dry-run the steps the validator built (AC4)', async () => {
    const validated = validate(QUICK, 'quick.yaml', {
      skillExists: () => true,
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
    }).workflow
    const run = open()
    await start(run, { text: QUICK, file: 'quick.yaml' }, { card: '627' })
    expect(frozenWorkflow(run).steps).toEqual(validated?.steps)
  })

  it('resumes from the frozen copy and recorded decisions after the source was edited to invalid (AC6)', async () => {
    const first = open()
    await start(first, { text: QUICK, file: 'quick.yaml' }, { card: '627' })
    await next(first)
    await record(first, 'implement', IMPLEMENTED, 'done')
    const resumed: RunDirectory = { files: first.files, dir: DIR }
    const edited = await start(
      resumed,
      { text: 'version: [broken', file: 'quick.yaml' },
      { card: '627' },
    )
    expect(edited.status).toBe('resumed')
    expect(await ready(resumed)).toEqual(['review'])
  })

  it('loads a run frozen before the plan boundary through the Pair parser (AC7)', async () => {
    const files = createMemoryFiles()
    await files.mkdir(DIR, { recursive: true })
    await files.writeFile(`${DIR}/workflow.yaml`, QUICK)
    await files.writeFile(
      `${DIR}/state.json`,
      JSON.stringify({
        schemaVersion: 1,
        workflow: { name: 'quick', hash: hashOf(QUICK) },
        card: '627',
        steps: { implement: { state: 'pending' }, review: { state: 'pending' } },
      }),
    )
    expect(await ready({ files, dir: DIR })).toEqual(['implement'])
  })

  it('gives a fan-out child the plan of its parent (AC6 edge)', async () => {
    const parent = open(PLAN)
    await start(parent, { text: QUICK, file: 'plan.ts' }, { card: '627' })
    const child = await openFanoutRun(parent, { id: 'implement' } as StepLaunch, '700')
    expect(child.plan).toBe(PLAN)
  })
})
