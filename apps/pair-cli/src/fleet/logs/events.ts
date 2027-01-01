import { runEnvelope, type RunnerIdentity } from '../projection/mapper'
import type { FleetLogRequest, FleetLogUnavailable } from '../protocol'

export type LogExecution = Omit<FleetLogRequest, 'id' | 'type' | 'round'> & {
  readonly round?: number | undefined
}

export const logKey = ({ repo, runId, instanceId, step, attempt, round }: LogExecution) =>
  JSON.stringify([repo, runId, instanceId, step, attempt, round])

interface Capture {
  readonly captureId: string
  readonly requestId?: string
  readonly unavailable?: FleetLogUnavailable
  readonly chunks: readonly string[]
}

export function logEvents(
  execution: LogExecution,
  identity: RunnerIdentity,
  now: number,
  capture: Capture,
) {
  const { step, attempt, round } = execution
  const { chunks, captureId, requestId, unavailable } = capture
  const texts = chunks.length ? chunks : ['']
  return texts.map((text, index) => ({
    ...runEnvelope(identity, execution, now),
    type: 'pair.fleet.v1.log.chunk',
    data: {
      step,
      attempt,
      ...(round !== undefined && { round }),
      captureId,
      ...(requestId && { requestId }),
      offset: 0,
      final: index === texts.length - 1,
      text,
      ...(unavailable && { unavailable }),
    },
  }))
}
