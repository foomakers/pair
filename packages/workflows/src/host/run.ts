import {
  finishFanoutGroup,
  openFanoutRun,
  recordFanout,
  RunLimitStop,
  type RunDirectory,
  type StepLaunch,
} from '../engine'
import { parkLaunch } from '../engine/launch'
import { checkLaunch } from '../engine/limits'
import { type StepResult } from '../kinds'
import { QuotaParkedError, rethrowRunPause } from '../diagnosis'
import { reopenRun } from '../telemetry'
import { recordLocked, serialized } from './lock'
import {
  type Writer,
  ended,
  executeMetered,
  flushOutcomes,
  observeRun,
  noteSkipped,
  telemetryWriter,
} from './metrics'
import { advanceStep, endStep, startStep } from './step'
import type { ObservedRun, RunOutcome, StepEvent, TelemetryOptions, WorkflowHost } from './types'

export async function runStep(
  host: WorkflowHost,
  run: ObservedRun,
  step: StepLaunch,
  writer?: Writer,
): Promise<StepEvent> {
  try {
    await host.waitForQuota?.()
    if (!step.exhaustedFault) checkLaunch(host.limit)
    return await executeReserved(host, run, step, writer)
  } catch (error) {
    if (!(error instanceof RunLimitStop)) throw error
    await serialized(run, () => parkLaunch(run, step, error))
    return {
      step: step.id,
      kind: step.kind,
      state: 'blocked',
      reason: error.reason,
      summary: error.message,
    }
  }
}

async function executeReserved(
  host: WorkflowHost,
  run: ObservedRun,
  step: StepLaunch,
  writer?: Writer,
): Promise<StepEvent> {
  if (step.each !== undefined) {
    const result = await executeFanout(host, run, step)
    await serialized(run, async () => {
      await recordFanout(run, step, result)
      if (result.status === 'ok') await finishFanoutGroup(run, step)
    })
    return endStep(host, step, result)
  }
  let launch: StepLaunch
  try {
    launch = await startStep(host, run, step)
  } catch (error) {
    rethrowRunPause(error)
    const result = await recordLocked(run, step.id, {
      status: 'blocked',
      reason: 'risk-floor-unavailable',
      summary: 'Could not read the PR risk floor.',
      detail: (error as Error).message,
    })
    return endStep(host, step, result)
  }
  const installed = host.skillOf ? { ...launch, uses: host.skillOf(launch) } : launch
  if (!step.exhaustedFault) checkLaunch(host.limit)
  const result = await executeMetered(host, run, installed, writer)
  await flushOutcomes(host, run, writer)
  return endStep(host, step, result)
}

export async function executeFanout(
  host: WorkflowHost,
  run: RunDirectory,
  step: StepLaunch,
): Promise<StepResult> {
  if (host.fanout !== undefined) return host.fanout(step, run)
  if (host.id !== undefined)
    return {
      status: 'failed',
      reason: 'fanout-unavailable',
      summary: 'The host cannot schedule the produced cards',
    }
  const results: RunOutcome[] = []
  for (const card of step.each?.cards ?? []) {
    checkLaunch(host.limit)
    const child = await openFanoutRun(run, step, card)
    const result = await runSteps(host, child.dir)
    if (result.limit) throw new RunLimitStop(result.limit)
    results.push(result)
  }
  return results.some(result => result.run !== 'done')
    ? { status: 'failed', reason: 'fanout-failed', summary: 'Some cards did not complete' }
    : { status: 'ok', summary: 'Cards completed' }
}

/** Steps launched and not yet recorded: each resolves to its event once its step is recorded. */
export function flyingSteps(host: WorkflowHost, run: ObservedRun, writer: Writer | undefined) {
  const flying = new Map<string, Promise<{ id: string; event: StepEvent }>>()
  const landed = async (): Promise<StepEvent> => {
    const { id, event } = await Promise.race(flying.values())
    flying.delete(id)
    return event
  }
  return {
    keys: () => [...flying.keys()],
    size: () => flying.size,
    start: (step: StepLaunch) =>
      flying.set(
        step.id,
        runStep(host, run, step, writer).then(event => ({ id: step.id, event })),
      ),
    landed,
    settle: () => Promise.allSettled(flying.values()),
    /** Let every flying step record; returns the last event recorded. */
    async drain(last: StepEvent | undefined): Promise<StepEvent | undefined> {
      let current = last
      while (flying.size > 0) current = await landed()
      return current
    },
  }
}

function runOptions(host: WorkflowHost) {
  return {
    ...(host.limit && { limit: host.limit }),
    ...(host.telemetryRoot !== undefined && { telemetryRoot: host.telemetryRoot }),
    ...(host.waitForQuota && { waitForQuota: host.waitForQuota }),
    ...(host.supervise && { supervise: host.supervise }),
    ...(host.emit && { emit: host.emit }),
    ...(host.takeProactive && { takeProactive: host.takeProactive }),
  }
}

/** The host loop over a started run: `next` → launch → `record`, until no step is running or ready. */
export async function runSteps(
  host: WorkflowHost,
  dir: string,
  telemetry?: TelemetryOptions,
): Promise<RunOutcome> {
  const run = observeRun({
    files: host.files,
    dir,
    ...runOptions(host),
    factorySpendId: telemetry?.factorySpendId,
  })
  const writer = telemetry && telemetryWriter(run, telemetry)
  if (writer === undefined) await reopenRun(run).catch(() => undefined)
  else await writer.reconcile()
  const flight = flyingSteps(host, run, writer)
  try {
    return await driveSteps(host, run, writer, flight)
  } catch (error) {
    // Keep the run lock until siblings already in flight have finished recording.
    if (error instanceof QuotaParkedError || error instanceof RunLimitStop) await flight.settle()
    throw error
  }
}

async function driveSteps(
  host: WorkflowHost,
  run: ObservedRun,
  writer: Writer,
  flight: ReturnType<typeof flyingSteps>,
): Promise<RunOutcome> {
  let last: StepEvent | undefined
  for (;;) {
    const found = await advanceStep(host, run, undefined, { inFlight: flight.keys() })
    await noteSkipped(writer, found)
    await flushOutcomes(host, run, writer)
    found.ready.forEach(flight.start)
    if (flight.size() === 0) {
      const result = await ended(run, found.state, found.event ?? last, writer)
      return found.limit ? { ...result, limit: found.limit } : result
    }
    if (found.ready.length === 0 && found.state !== 'running') {
      // Nothing new may launch: let the flying steps record, then ask again.
      last = await flight.drain(last)
      continue
    }
    last = await flight.landed()
    if (last.state === 'skipped') {
      last = await flight.drain(last)
      return ended(run, 'skipped', last, writer)
    }
  }
}
