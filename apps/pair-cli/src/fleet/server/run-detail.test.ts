import { expect, it } from 'vitest'
import { FLEET_EXAMPLES, type FleetEvent } from '../protocol'
import { project } from './projection'
import { runDetail } from './run-detail'

const snapshot = FLEET_EXAMPLES['pair.fleet.v1.run.snapshot']
const row = FLEET_EXAMPLES['pair.fleet.v1.telemetry.row']

// #888 AC5: count each parallel execution once, including revised telemetry.
it('#888 distinguishes elapsed span from cumulative work and preserves token sources', () => {
  const run = project(undefined, {
    ...snapshot,
    data: {
      ...snapshot.data,
      steps: [
        { step: 'left', state: 'ok' },
        { step: 'right', state: 'ok' },
      ],
    },
  })!
  const execution = (
    step: string,
    durationMs: number,
    pairseq: number,
  ): FleetEvent<'pair.fleet.v1.telemetry.row'> => ({
    ...row,
    pairseq,
    data: {
      ...row.data,
      step,
      attempt: 1,
      status: 'ok',
      durationMs,
      tokens: { ...row.data.tokens, written: { source: 'estimated', value: 10 } },
    },
  })
  const detail = runDetail(run, [
    execution('left', 5000, 5),
    execution('right', 1500, 6),
    execution('left', 2000, 7),
  ])
  expect(detail).toMatchObject({
    elapsedMs: 2000,
    workMs: 3500,
    steps: [
      {
        step: 'left',
        attempts: [
          {
            attempt: 1,
            durationMs: 2000,
            tokens: {
              read: { source: 'measured', value: 1200 },
              cached: { source: 'unknown', value: null },
              written: { source: 'estimated', value: 10 },
            },
          },
        ],
      },
      { step: 'right' },
    ],
  })
})

// #888 AC3: snapshot observations aren't execution times or workflow progress.
it('#888 leaves missing metrics unavailable even when a step was observed', () => {
  const run = project(undefined, snapshot)!
  expect(runDetail(run, [snapshot])).toMatchObject({
    elapsedMs: null,
    workMs: null,
    workflowProgress: null,
  })
})
