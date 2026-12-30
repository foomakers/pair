import { addressedSteps, progress, type RunStateFile } from '@pair/workflows'
import { FLEET_V2_SNAPSHOT, type FleetEvent } from '../protocol'
import type { SanitizedFleetEvent } from '../redaction/sanitize'
import { runStatus, type RunObservation, type runEnvelope } from './mapper'

export function runSnapshot(
  run: RunObservation,
  envelope: ReturnType<typeof runEnvelope>,
  protocol: number,
  children: readonly RunStateFile[],
): SanitizedFleetEvent {
  const { state, workflow } = run
  const { card, configuration, loops } = state
  const data: FleetEvent<'pair.fleet.v1.run.snapshot'>['data'] = {
    state: runStatus(run),
    workflow: state.workflow,
    ...(card && { card }),
    ...(configuration && { configuration: { hash: configuration.hash } }),
    steps: addressedSteps(workflow).map(({ id }) => {
      const saved = state.steps[id]
      const { executions, round, summary, reason } = saved ?? {}
      return {
        step: id,
        state: saved?.state ?? 'pending',
        ...(executions !== undefined && { executions }),
        ...(round !== undefined && { round }),
        ...(summary !== undefined && { summary }),
        ...(reason !== undefined && { reason }),
      }
    }),
    ...(loops && {
      loops: Object.entries(loops).map(([step, { round, max, exhausted }]) => ({
        step,
        round,
        max,
        ...(exhausted !== undefined && { exhausted }),
      })),
    }),
  }
  return protocol === 2
    ? {
        ...envelope,
        type: FLEET_V2_SNAPSHOT,
        data: { ...data, progress: progress(workflow, state, children) },
      }
    : { ...envelope, type: 'pair.fleet.v1.run.snapshot', data }
}
