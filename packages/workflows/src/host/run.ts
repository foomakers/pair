import {
  finishFanoutGroup,
  openFanoutRun,
  recordFanout,
  type RunDirectory,
  type StepLaunch,
} from '../engine'
import { type StepResult } from '../kinds'
import { QuotaParkedError, rethrowQuotaPark } from '../diagnosis'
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
  await host.waitForQuota?.()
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
    launch = await startStep(host, step)
  } catch (error) {
    rethrowQuotaPark(error)
    const result = await recordLocked(run, step.id, {
      status: 'blocked',
      reason: 'risk-floor-unavailable',
      summary: 'Could not read the PR risk floor.',
      detail: (error as Error).message,
    })
    return endStep(host, step, result)
  }
  const installed = host.skillOf ? { ...launch, uses: host.skillOf(launch) } : launch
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
    const child = await openFanoutRun(run, step, card)
    results.push(await runSteps(host, child.dir))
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

function runHooks(host: WorkflowHost) {
  return {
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
    ...(host.telemetryRoot !== undefined && { telemetryRoot: host.telemetryRoot }),
    ...runHooks(host),
  })
  const writer = telemetry && telemetryWriter(run, telemetry)
  if (writer === undefined) await reopenRun(run).catch(() => undefined)
  else await writer.reconcile()
  const flight = flyingSteps(host, run, writer)
  try {
    return await driveSteps(host, run, writer, flight)
  } catch (error) {
    // Keep the run lock until siblings already in flight have finished recording.
    if (error instanceof QuotaParkedError) await flight.settle()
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
    if (flight.size() === 0) return ended(run, found.state, found.event ?? last, writer)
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
