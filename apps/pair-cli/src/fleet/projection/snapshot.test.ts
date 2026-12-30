import { createMemoryFiles, frozenWorkflow, requireState, STATE_FILE, start } from '@pair/workflows'
import { expect, it } from 'vitest'
import { FLEET_EXAMPLES } from '../protocol'
import { runEnvelope } from './mapper'
import { runSnapshot } from './snapshot'

// #885 T-4 preserves the v1 snapshot shape for hubs that select protocol 1.
it('projects pending steps without progress in a v1 snapshot', async () => {
  const example = FLEET_EXAMPLES['pair.fleet.v1.run.snapshot']
  const run = { files: createMemoryFiles(), dir: `/repo/.pair/working/runs/${example.pairrun}` }
  await start(
    run,
    {
      file: 'quick.yaml',
      text: 'version: 1\nname: quick\nsteps:\n  inspect: { kind: generic, skill: inspect }\n',
    },
    { card: '885' },
  )
  const observation = {
    source: run.files.readFileSync(`${run.dir}/${STATE_FILE}`),
    state: requireState(run),
    workflow: frozenWorkflow(run),
  }
  const envelope = runEnvelope(
    { runnerId: example.pairrunner, bootId: example.pairboot },
    { repo: example.pairrepo, runId: example.pairrun, instanceId: 'legacy' },
    Date.parse(example.time),
  )

  const snapshot = runSnapshot(observation, envelope, 1, [])

  expect(snapshot).toMatchObject({
    type: 'pair.fleet.v1.run.snapshot',
    data: { steps: [{ step: 'inspect', state: 'pending' }] },
  })
  expect(snapshot.data).not.toHaveProperty('progress')
})
