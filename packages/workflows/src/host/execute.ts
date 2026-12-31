import { buildMessage, checkAgentResult } from '../dispatch'
import {
  recordContextFallback,
  recordFault,
  saveWait,
  STATE_FILE,
  type RunDirectory,
  type RunStateFile,
  type StepLaunch,
  type StepExecutionIdentity,
} from '../engine'
import { checkLaunch, RunLimitStop } from '../engine/limits'
import { violations } from '../schema'
import { type Diagnosis, type FaultAttempt } from '../diagnosis'
import { kindOf, stepKind, type StepKind, type StepResult } from '../kinds'
import { recordLocked, serialized } from './lock'
import { scriptOutcome, scriptStdin } from './script'
import {
  confirmed,
  exhaustedReturnFault,
  faultResult,
  gated,
  recordResult,
  recordWithCondition,
} from './record'
import type {
  AgentContext,
  AgentLaunchResult,
  AgentReply,
  Exchange,
  OnRetry,
  StepExecutionResult,
  WorkflowHost,
} from './types'

/** #918: sits outside the agent launch, so it never counts towards a stall. */
async function waitForRetry(host: WorkflowHost, run: RunDirectory, { id }: StepLaunch) {
  const wait = JSON.parse(run.files.readFileSync(`${run.dir}/${STATE_FILE}`)) as RunStateFile
  const due = wait.steps[id]?.waitingForRetry
  if (due === undefined || host.backoff === undefined) return
  const left = Date.parse(due.at) - host.backoff.now()
  if (left > 0) {
    host.reportWaiting?.(id, due)
    await host.backoff.sleep(left)
  }
  checkLaunch(run.limit)
  await serialized(run, () => saveWait(run, id, undefined))
}

/** The input failure, if any, before a local or delegated launch. */
export function stepInputFailure(step: StepLaunch): StepResult | undefined {
  const missing = violations(stepKind(step.kind, step.contract).inputs, step.inputs)
  if (missing.length === 0) return undefined
  return {
    status: 'failed',
    reason: 'invalid-input',
    summary: `The ${step.kind} step is missing valid inputs`,
    detail: missing.map(issue => issue.path.join('.') + ': ' + issue.problem).join('; '),
  }
}

export function recordExhausted(
  hostDriver: WorkflowHost,
  run: RunDirectory,
  step: StepLaunch,
  fault: FaultAttempt,
) {
  const { host = 'pair-run', model } = fault.origin ?? {}
  return recordWithCondition(hostDriver, run, step, {
    result: exhaustedReturnFault(run, step, fault) ?? faultResult(step.retries, { fault }),
    options: { host, model, attempt: step.attempt },
  })
}

/** A limit can stop gates or supervision, never discard the result they were settling. */
async function keepingResult<T>(
  result: StepResult,
  execution: StepExecutionIdentity,
  settleResult: () => Promise<T>,
): Promise<T> {
  try {
    return await settleResult()
  } catch (error) {
    if (!(error instanceof RunLimitStop)) throw error
    throw new RunLimitStop(error.reason, { result, execution })
  }
}

/** Reserve the retry of a faulted attempt. A limit can refuse it, never lose the attempt's record. */
async function reserveRetry(
  host: WorkflowHost,
  run: RunDirectory,
  exchange: Exchange,
  {
    fault,
    result,
    origin,
    onRetry,
  }: {
    fault: Diagnosis
    result: StepResult
    origin?: Exchange['origin']
    onRetry?: OnRetry | undefined
  },
): Promise<StepLaunch | undefined> {
  exchange.diagnosis = fault
  try {
    return await serialized(run, () =>
      recordFault(run, exchange.step, fault, { origin, backoff: host.backoff }),
    )
  } catch (error) {
    if (error instanceof RunLimitStop) await onRetry?.(result)
    throw error
  }
}

/** Settle what an earlier start received, without launching the step again. */
async function settlePending(
  host: WorkflowHost,
  run: RunDirectory,
  step: StepLaunch,
): Promise<StepExecutionResult | undefined> {
  if (step.pendingSuccess !== undefined)
    return recordResult(host, run, step, {
      ...(await confirmed(host, run, step, step.pendingSuccess)),
      handoff: step.pendingSuccess.handoff,
    })
  return step.pendingResult && settleParsedResult(host, run, step, step.pendingResult)
}

export async function execute(
  host: WorkflowHost,
  run: RunDirectory,
  exchange: Exchange,
  onRetry?: OnRetry,
): Promise<StepExecutionResult> {
  const { step } = exchange
  if (step.exhaustedFault !== undefined) {
    exchange.diagnosis = step.exhaustedFault
    return recordExhausted(host, run, step, step.exhaustedFault)
  }
  const settled = await settlePending(host, run, step)
  if (settled !== undefined) return settled
  if (step.interactive === true && host.parkInteractive !== undefined)
    return recordLocked(run, step.id, host.parkInteractive)
  const kind = kindOf(step.kind)
  const failure = stepInputFailure(step)
  if (failure !== undefined) return recordLocked(run, step.id, failure)
  if (step.script !== undefined) return executeScript(host, run, exchange, onRetry)
  if (kind.host === true) return executeHostKind(host, run, exchange)
  if (step.kind === 'refine-story' && step.with['mode'] !== 'autonomous')
    return recordLocked(run, step.id, {
      status: 'needs-decision',
      reason: 'interactive-refinement',
      summary:
        'Run pair-process-refine-story in an interactive session or configure autonomous refinement.',
    })
  return executeAgent(host, run, exchange, onRetry)
}

async function executeHostKind(
  host: WorkflowHost,
  run: RunDirectory,
  exchange: Exchange,
): Promise<StepExecutionResult> {
  const { step } = exchange
  await waitForRetry(host, run, step)
  exchange.sent = JSON.stringify(step.with)
  const result: StepResult =
    host.perform === undefined
      ? {
          status: 'failed',
          reason: 'no-executor',
          summary: `the host cannot run a ${step.kind} step`,
        }
      : await gated(host, step, (await host.perform(step)) as StepResult)
  return recordResult(host, run, step, { result })
}

/** Runs the step's script, retrying a failed run like an agent fault; the script reruns as it is. */
export async function executeScript(
  host: WorkflowHost,
  run: RunDirectory,
  exchange: Exchange,
  onRetry?: OnRetry,
): Promise<StepExecutionResult> {
  if (host.runScript === undefined)
    return recordLocked(run, exchange.step.id, {
      status: 'failed',
      reason: 'no-executor',
      summary: 'the host cannot run a script',
    })
  for (;;) {
    delete exchange.diagnosis
    const { step } = exchange
    checkLaunch(run.limit)
    await waitForRetry(host, run, step)
    checkLaunch(run.limit)
    exchange.sent = scriptStdin(step)
    const ran = await host.runScript(step, exchange.sent)
    exchange.final = ran.stderr
    const { result, fault } = scriptOutcome(step, ran)
    if (fault === undefined)
      return keepingResult(result, {}, async () =>
        recordResult(host, run, step, {
          result: await gated(host, step, result),
          output: ran.stderr,
        }),
      )
    const next = await reserveRetry(host, run, exchange, { fault, result, onRetry })
    if (next === undefined)
      return keepingResult(result, {}, () =>
        recordWithCondition(host, run, step, {
          result,
          options: { output: ran.stderr, host: host.id, attempt: step.attempt },
        }),
      )
    await onRetry?.(result)
    exchange.step = next
  }
}

export async function executeAgent(
  host: WorkflowHost,
  run: RunDirectory,
  exchange: Exchange,
  onRetry?: OnRetry,
): Promise<StepExecutionResult> {
  const reply = await launchWithRetries(host, run, exchange, onRetry)
  const current = exchange.step
  if ('unsafe' in reply)
    return recordLocked(run, current.id, {
      status: 'failed',
      reason: 'unsafe-value',
      summary: reply.unsafe,
    })
  const execution = { ...exchange.identity, model: exchange.model }
  if ('fault' in reply) {
    const result =
      exhaustedReturnFault(run, current, reply.fault) ?? faultResult(current.retries, reply)
    return keepingResult(result, execution, () =>
      recordWithCondition(host, run, current, {
        result,
        options: {
          output: reply.invalid?.final,
          host: host.id,
          ...execution,
          attempt: current.attempt,
        },
      }),
    )
  }
  return settleParsedResult(host, run, current, { ...reply, execution })
}

/** Settle the final message after a host's agent or conversation completes. */
export function settleAgentStep(
  host: WorkflowHost,
  run: RunDirectory,
  step: StepLaunch,
  { final, ...execution }: { final: string } & StepExecutionIdentity,
): Promise<StepExecutionResult> {
  const { result } = checkAgentResult(final, stepKind(step.kind, step.contract))
  return settleParsedResult(host, run, step, { final, execution, result })
}

export async function settleParsedResult(
  host: WorkflowHost,
  run: RunDirectory,
  step: StepLaunch,
  {
    final,
    execution,
    result,
  }: {
    final?: string
    execution: StepExecutionIdentity
    result: StepResult
  },
): Promise<StepExecutionResult> {
  // Leave the step running on disk so the next invocation can retry it.
  if (step.kind === 'implement' && result.status === 'failed' && result.reason === 'card-held')
    return { ...result, status: 'skipped', reason: result.reason }
  return keepingResult(result, execution, async () => {
    const checked = await gated(host, step, result)
    return recordResult(host, run, step, {
      ...(await confirmed(host, run, step, checked)),
      output: final,
      execution,
      handoff: result.handoff,
    })
  })
}

export function replyOf(
  launched: Exclude<AgentLaunchResult, { sessionMissing: true }>,
  kind: StepKind,
  elapsedMs: number,
): AgentReply {
  if ('fault' in launched) return launched
  const { final, process } = launched
  const { valid, result } = checkAgentResult(final, kind)
  if (valid) return { result, final }
  return {
    fault: {
      ...(process ?? { exitCode: null, signal: null, elapsedMs, stderrTail: [] }),
      kind: 'invalid-result',
      detail: result.detail ?? result.summary,
    },
    invalid: { result, final },
  }
}

export function resumeContext(host: WorkflowHost, step: StepLaunch): AgentContext {
  if (step.context !== 'resume') return {}
  if (step.interrupted) return { fallback: 'the step was interrupted' }
  const previous = step.previousAgent
  if (previous === undefined) return { fallback: 'no preceding agent step' }
  if (previous.host !== host.id) return { fallback: 'the preceding step used another host' }
  const engine = host.resumeEngineOf?.(step.id)
  if (engine === undefined) return { fallback: 'the selected engine cannot resume' }
  if (previous.engine !== engine) return { fallback: 'the preceding step used a different engine' }
  if (!previous.sessionId || !/^[a-z0-9][a-z0-9_-]*$/i.test(previous.sessionId))
    return { fallback: 'the preceding step has no usable session ID' }
  return { sessionId: previous.sessionId }
}

export async function reportFallback(
  host: WorkflowHost,
  run: RunDirectory,
  step: StepLaunch,
  reason: string,
) {
  await serialized(run, () => recordContextFallback(run, step, reason))
  host.reportContextFallback?.(step.id, reason)
}

export async function launchInContext(
  host: WorkflowHost,
  run: RunDirectory,
  exchange: Exchange,
  context: AgentContext,
) {
  const { step } = exchange
  for (;;) {
    delete exchange.usage
    const { sessionId } = context
    try {
      const launch = {
        ...step,
        ...(exchange.feedback !== undefined && { feedback: exchange.feedback }),
      }
      if (sessionId !== undefined) delete launch.handoff
      exchange.sent = buildMessage(launch, stepKind(step.kind, step.contract), {
        ...host,
        style: host.styleOf?.(step.id) ?? host.style,
      })
    } catch (error) {
      return { unsafe: (error as Error).message }
    }
    const launched = await host.launch(
      step,
      exchange.sent,
      usage => {
        exchange.usage = usage
      },
      sessionId,
    )
    if (!('sessionMissing' in launched)) return launched
    if (sessionId === undefined)
      throw new Error('the host reported a missing session on a fresh launch')
    await reportFallback(host, run, step, 'the preceding session is unavailable')
    delete context.sessionId
  }
}

export async function launchWithRetries(
  host: WorkflowHost,
  run: RunDirectory,
  exchange: Exchange,
  onRetry: OnRetry | undefined,
): Promise<AgentReply | { unsafe: string }> {
  const context = resumeContext(host, exchange.step)
  if (context.fallback !== undefined)
    await reportFallback(host, run, exchange.step, context.fallback)
  for (;;) {
    delete exchange.diagnosis
    const { step } = exchange
    checkLaunch(run.limit)
    await waitForRetry(host, run, step)
    checkLaunch(run.limit)
    const start = Date.now()
    const launched = await launchInContext(host, run, exchange, context)
    if ('unsafe' in launched) return launched
    exchange.model = launched.model
    exchange.identity = { engine: launched.settings?.engine, sessionId: launched.sessionId }
    exchange.final = 'final' in launched ? launched.final : ''
    const reply = replyOf(launched, stepKind(step.kind, step.contract), Date.now() - start)
    if (!('fault' in reply)) return reply
    const origin = faultOrigin(exchange.origin, launched)
    const result = faultResult(step.retries, reply)
    const next = await reserveRetry(host, run, exchange, {
      fault: reply.fault,
      result,
      origin,
      onRetry,
    })
    // The agent gets the per-field detail of a rejected result, never its raw output.
    if (reply.fault.kind === 'invalid-result') exchange.feedback = reply.fault.detail
    else delete exchange.feedback
    if (next === undefined) return reply
    await onRetry?.(result)
    exchange.step = next
  }
}

export function faultOrigin(origin: Exchange['origin'], launched: AgentLaunchResult) {
  return (
    origin && {
      ...(launched.settings ?? origin),
      host: origin.host,
      ...(launched.model !== undefined && { model: launched.model }),
    }
  )
}
