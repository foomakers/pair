import {
  decisionOf,
  escalationCommentTarget,
  faultsOf,
  findingCountsOf,
  frozenWorkflow,
  RunLimitStop,
  type EngineOutcome,
  type RunDirectory,
  type RunEndStatus,
  type RunState,
  type SkippedStep,
  type StepLaunch,
  type Started,
} from '../engine'
import { addressedSteps, escalationAction } from '../grammar'
import { type FaultAttempt } from '../diagnosis'
import { kindOf, type StepResult } from '../kinds'
import {
  adoptLegacyLedger,
  closeRun,
  reopenRun,
  estimated,
  measured,
  recordMissingFaultSteps,
  recoveredExecution,
  recordStep,
  skippedExecution,
  UNKNOWN_TOKENS,
  type StepExecution,
} from '../telemetry'
import { execute } from './execute'
import { serialized } from './lock'
import { faultResult } from './record'
import type {
  Exchange,
  ObservedRun,
  RunOutcome,
  StepEvent,
  StepExecutionResult,
  TelemetryOptions,
  TimedExchange,
  WorkflowHost,
} from './types'

export function recoveredOrigin(origin: FaultAttempt['origin']) {
  const { host = 'pair-run', engine = 'unknown', model, effort } = origin ?? {}
  return { host, settings: { engine, model, effort } }
}

export function* recoverableFaults(run: RunDirectory, now: () => Date) {
  const faults = faultsOf(run)
  if (faults.length === 0) return
  const steps = new Map(addressedSteps(frozenWorkflow(run)).map(step => [step.id, step]))
  const recoveredAt = now()
  for (const { step: id, attempts } of faults) {
    const step = steps.get(id)
    if (step === undefined || step.kind === 'loop') continue
    const { kind, skill, retries } = step
    for (const { attempt, round, origin, factorySpendId, ...diagnosis } of attempts) {
      const { status, reason } = faultResult(retries, { fault: diagnosis })
      yield {
        step: {
          id,
          kind,
          uses: skill ?? kindOf(kind).defaultSkill ?? '',
          attempt,
          ...(round !== undefined && { round }),
        },
        ...recoveredOrigin(origin),
        factorySpendId,
        // The exact start time was not persisted alongside the diagnosis.
        startedAt: recoveredAt,
        status,
        ...(reason !== undefined && { reason }),
        diagnosis,
      }
    }
  }
}

export function telemetryGuard(telemetry: TelemetryOptions, subject = 'telemetry') {
  let told = false
  return async (write: () => Promise<void>): Promise<void> => {
    try {
      await write()
    } catch (error) {
      if (!told)
        telemetry.warn?.(
          `${subject} was not written: ${(error as Error).message} — the run goes on without it`,
        )
      told = true
    }
  }
}

export function recordExhaustedTelemetry(
  run: ObservedRun,
  { launch, fault }: { launch: StepLaunch; fault: FaultAttempt },
  result: StepExecutionResult,
  startedAt: Date,
) {
  const { factorySpendId, ...diagnosis } = fault
  return recordStep(
    { ...run, factorySpendId },
    recoveredExecution({
      step: launch,
      startedAt,
      status: result.status,
      diagnosis,
      ...recoveredOrigin(fault.origin),
      ...(result.reason !== undefined && { reason: result.reason }),
      ...escalationOf(run.outcomes.find(outcome => outcome.id === launch.id)),
    }),
  )
}

export function closeWithFaults(run: RunDirectory, status: RunEndStatus, now: () => Date) {
  const faults = [...recoverableFaults(run, now)]
  return faults.length === 0 ? closeRun(run, status) : recordMissingFaultSteps(run, faults, status)
}

/** One decision row for each step passed over by its `when`; the clock is read only for those. */
async function recordSkipped(
  run: ObservedRun,
  host: TelemetryOptions['host'],
  now: () => Date,
  steps: readonly SkippedStep[],
) {
  const unmeteredRun = { ...run, factorySpendId: undefined }
  for (const one of steps)
    if (one.decision !== undefined)
      await recordStep(
        unmeteredRun,
        skippedExecution({ ...one, decision: one.decision }, host, now()),
      )
}

/**
 * The run's telemetry, when it is on. It never fails a run: the first write error is reported, and
 * the run goes on without it.
 */
export function telemetryWriter(run: ObservedRun, telemetry: TelemetryOptions) {
  const guard = telemetryGuard(telemetry)
  const guardCheckpoint = telemetryGuard(telemetry, 'factory progress checkpoint')
  const meteredRun = { ...run, factorySpendId: telemetry.factorySpendId }
  const safe = (write: () => Promise<void>, checkpoint = false) =>
    serialized(run, async () => {
      await guard(async () => {
        await adoptLegacyLedger(run)
        await write()
      })
      if (checkpoint && telemetry.checkpointSpend) await guardCheckpoint(telemetry.checkpointSpend)
    })
  const now = telemetry.now ?? (() => new Date())
  const step = (execution: Omit<StepExecution, 'host' | 'settings'>, model?: string) =>
    safe(
      () =>
        recordStep(meteredRun, {
          ...execution,
          host: telemetry.host,
          settings:
            execution.step.kind === 'loop'
              ? { engine: 'pair' }
              : { ...telemetry.settings(execution.step.id), ...(model !== undefined && { model }) },
        }),
      true,
    )
  return {
    now,
    host: telemetry.host,
    settings: telemetry.settings,
    reconcile: (terminal?: RunEndStatus) =>
      safe(() => recordMissingFaultSteps(run, recoverableFaults(run, now), terminal)),
    step,
    skipped: (steps: readonly SkippedStep[]) =>
      safe(() => recordSkipped(run, telemetry.host, now, steps)),
    exhausted: (launch: StepLaunch, fault: FaultAttempt, result: StepExecutionResult) =>
      safe(() => recordExhaustedTelemetry(run, { launch, fault }, result, now()), true),
    execution: (
      launch: StepLaunch,
      result: StepExecutionResult,
      exchange: TimedExchange,
      endedAt = now(),
    ) => step(telemetryExecution(run, launch, result, { ...exchange, endedAt }), exchange.model),
    reopen: () =>
      safe(async () => {
        if (run.telemetryRoot === undefined) await reopenRun(run)
      }),
    close: (status: RunOutcome['run']) => safe(() => closeWithFaults(run, status, now)),
  }
}

export function telemetryExecution(
  run: ObservedRun,
  launch: StepLaunch,
  result: StepExecutionResult,
  exchange: TimedExchange & { endedAt: Date },
): Omit<StepExecution, 'host' | 'settings'> {
  return {
    step: launch,
    startedAt: exchange.startedAt,
    durationMs: Math.max(0, exchange.endedAt.getTime() - exchange.startedAt.getTime()),
    tokens: exchange.usage
      ? measured(exchange.usage)
      : launch.pendingResult || exchange.unknownUsage
        ? UNKNOWN_TOKENS
        : estimated(exchange.sent, exchange.final),
    ...(exchange.diagnosis !== undefined && { diagnosis: exchange.diagnosis }),
    status: result.status,
    ...(result.reason !== undefined && { reason: result.reason }),
    ...(launch.kind === 'review' && {
      findingCounts: findingCountsOf(run, launch.id, launch.round),
    }),
    ...escalationOf(run.outcomes.find(outcome => outcome.id === launch.id)),
    ...decisionField(run, launch),
  }
}

/** The stored `when` decision of this execution, read from run state, never recomputed. */
const decisionField = (run: RunDirectory, launch: StepLaunch) => {
  const decision = decisionOf(run, launch.id, launch.round, launch.attempt)
  return decision === undefined ? {} : { decision }
}

/** Records the steps a `next` result passed over by their `when`. */
export const noteSkipped = (writer: Writer, found: { readonly skipped?: readonly SkippedStep[] }) =>
  writer?.skipped(found.skipped ?? [])

export type Writer = ReturnType<typeof telemetryWriter> | undefined

/** Restore an interrupted terminal fault write without reopening the run or launching a step. */
export async function recoverTerminalFaults(status: Started['status'], writer: Writer) {
  if (writer === undefined || status === 'started' || status === 'resumed') return
  await writer.reconcile(status === 'complete' ? 'done' : status)
}

export function observeRun(run: RunDirectory): ObservedRun {
  const outcomes: EngineOutcome[] = []
  return { ...run, outcomes, observeOutcome: outcome => outcomes.push(outcome) }
}

export function escalationOf(outcome: EngineOutcome | undefined): Pick<StepExecution, 'escalate'> {
  if (outcome === undefined) return {}
  const action = escalationAction(outcome.rule)
  return action === undefined ? {} : { escalate: { status: outcome.status, do: action } }
}

export async function commentOnEscalation(
  host: Pick<WorkflowHost, 'commentOnCard' | 'warn'>,
  run: RunDirectory,
  outcome: EngineOutcome,
): Promise<void> {
  if (typeof outcome.rule !== 'object') return
  try {
    if (host.commentOnCard === undefined) throw new Error('the host does not support card comments')
    const body = outcome.rule.comment.replaceAll(
      '{reason}',
      () => outcome.reason ?? 'no reason given',
    )
    const target = await serialized(run, () => escalationCommentTarget(run, outcome))
    await host.commentOnCard({ ...target, body })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    host.warn?.(`${outcome.id}: escalation comment was not written (${reason})`)
  }
}

export async function flushOutcomes(
  host: Pick<WorkflowHost, 'commentOnCard' | 'warn'>,
  run: ObservedRun,
  writer?: Writer,
): Promise<void> {
  for (const outcome of run.outcomes.splice(0)) {
    await commentOnEscalation(host, run, outcome)
    if (writer === undefined || outcome.status !== 'exhausted') continue
    const { id, round, reason, status } = outcome
    await writer.step({
      step: { id, kind: 'loop', uses: '', attempt: round, round },
      startedAt: writer.now(),
      durationMs: 0,
      tokens: measured({ read: 0, cached: 0, written: 0 }),
      status,
      reason,
      ...escalationOf(outcome),
    })
  }
}

/** What a limit parks: the result a step returned, or the usage of an interrupted one. */
function parkedResult({ usage, diagnosis }: Exchange, stop: RunLimitStop): StepResult | undefined {
  if (stop.pendingResult) return stop.pendingResult.result
  // A fault was reported when the limit refused its retry.
  if ((usage === undefined && !stop.launched) || diagnosis !== undefined) return undefined
  return { status: 'blocked', reason: stop.reason, summary: stop.message }
}

/** Report a step once it settles, or when a limit parks it. */
async function executeReported(
  host: WorkflowHost,
  run: ObservedRun,
  exchange: Exchange,
  report: (result: StepExecutionResult) => Promise<void>,
): Promise<StepExecutionResult> {
  const { step } = exchange
  try {
    const result = await execute(host, run, exchange, report)
    await report(result)
    return result
  } catch (error) {
    if (error instanceof RunLimitStop && !step.pendingResult) {
      if (error.launched && exchange.usage === undefined) exchange.unknownUsage = true
      const parked = parkedResult(exchange, error)
      if (parked) await report(parked)
    }
    throw error
  }
}

/** One step, timed and metered when telemetry is on. */
export async function executeMetered(
  host: WorkflowHost,
  run: ObservedRun,
  step: StepLaunch,
  writer: Writer,
): Promise<StepExecutionResult> {
  const source = host.id ?? writer?.host
  const origin = source && { host: source, ...writer?.settings(step.id) }
  const exchange: Exchange = { step, origin, sent: '', final: '' }
  if (writer === undefined) return execute(host, run, exchange)
  if (step.exhaustedFault !== undefined) {
    const result = await execute(host, run, exchange)
    await writer.exhausted(step, step.exhaustedFault, result)
    return result
  }
  let startedAt = writer.now()
  const report = async (result: StepExecutionResult) => {
    const endedAt = writer.now()
    await writer.execution(exchange.step, result, { ...exchange, startedAt }, endedAt)
    startedAt = endedAt
  }
  return executeReported(host, run, exchange, report)
}

export async function ended(
  run: RunDirectory,
  state: RunState | RunEndStatus,
  last: StepEvent | undefined,
  writer: Writer,
): Promise<RunOutcome> {
  const outcome = state === 'running' ? 'failed' : state
  await writer?.close(outcome)
  const faults = faultsOf(run)
  return {
    run: outcome,
    ...(last !== undefined && { last }),
    ...(faults.length > 0 && { faults }),
  }
}
