import {
  createMemoryFiles,
  frozenWorkflow,
  next,
  record,
  recordFault,
  requireState,
  STATE_FILE,
  start,
} from '@pair/workflows'
import { expect, it } from 'vitest'
import { FLEET_EXAMPLES } from '../protocol'
import { runEnvelope, runTransitions } from './mapper'

// #885 T-3 test plan: project faults and outcomes from saved step transitions.
it('projects a fault once before its retry and ends the run when the retry succeeds', async () => {
  const example = FLEET_EXAMPLES['pair.fleet.v1.step.fault']
  const run = { files: createMemoryFiles(), dir: `/repo/.pair/working/runs/${example.pairrun}` }
  await start(
    run,
    {
      file: 'quick.yaml',
      text: 'version: 1\nname: quick\nsteps:\n  inspect: { kind: generic, skill: inspect, retries: 1 }\n',
    },
    { card: '885' },
  )
  const launch = (await next(run)).ready[0]!
  const workflow = frozenWorkflow(run)
  const observe = () => ({
    source: run.files.readFileSync(`${run.dir}/${STATE_FILE}`),
    state: requireState(run),
    workflow,
  })
  const running = observe()
  const envelope = runEnvelope(
    { runnerId: example.pairrunner, bootId: example.pairboot },
    { repo: example.pairrepo, runId: example.pairrun, instanceId: 'legacy' },
    Date.parse(example.time),
  )
  const diagnosis = { ...example.data.fault, stderrTail: [...example.data.fault.stderrTail] }
  await recordFault(run, launch, diagnosis)
  const retry = observe()

  expect(runTransitions(retry, running, envelope)).toMatchObject([
    { type: 'pair.fleet.v1.step.fault', data: { step: 'inspect', attempt: 1, fault: diagnosis } },
    { type: 'pair.fleet.v1.step.started', data: { step: 'inspect', attempt: 2 } },
  ])

  await record(run, 'inspect', { status: 'ok', summary: 'Inspection complete' })
  expect(runTransitions(observe(), retry, envelope)).toMatchObject([
    {
      type: 'pair.fleet.v1.step.ended',
      data: { step: 'inspect', attempt: 2, state: 'ok', summary: 'Inspection complete' },
    },
    { type: 'pair.fleet.v1.run.ended', data: { status: 'done' } },
  ])
})
