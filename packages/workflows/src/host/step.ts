import {
  formatDecision,
  next,
  skipEmptyFanout,
  type RunDirectory,
  type SkippedStep,
  type StepLaunch,
  saveWait,
} from '../engine'
import { RESOLVE_CONFLICTS, type Assignment } from '../grammar'
import { stepBoundary } from './eligibility'
import { serialized } from './lock'
import type { StepEvent, StepExecutionResult, WorkflowHost } from './types'

export const assignmentAtStart = (step: StepLaunch): Assignment | undefined =>
  step.pendingSuccess === undefined ? step.assignment?.value : undefined

export const starting = (step: StepLaunch): StepEvent => ({
  step: step.id,
  kind: step.kind,
  state: 'running',
})

export async function skipEmpty(host: WorkflowHost, run: RunDirectory, step?: StepLaunch) {
  if (step?.each === undefined || step.each.cards.length > 0) return false
  await serialized(run, () => skipEmptyFanout(run, step))
  host.report?.({ step: step.id, kind: step.kind, state: 'skipped', summary: 'no cards produced' })
  return true
}

export async function skipEmptyAny(
  host: WorkflowHost,
  run: RunDirectory,
  ready: readonly StepLaunch[],
) {
  for (const step of ready) if (await skipEmpty(host, run, step)) return true
  return false
}

export const fanoutOrBlocked = (step: StepLaunch, canStart?: (step: StepLaunch) => boolean) =>
  canStart?.(step) === false || step.each !== undefined

/** `next`, checking the card is still eligible at the boundary it launches from. */
function nextAtBoundary(
  host: WorkflowHost,
  run: RunDirectory,
  canStart: ((step: StepLaunch) => boolean) | undefined,
  { approval, preflight, inFlight }: NonNullable<Parameters<typeof advanceStep>[3]>,
) {
  return serialized(run, async () => {
    const boundary = stepBoundary(host, run)
    const found = await next(run, host.card?.bind(host), [], {
      check: async step => {
        await boundary.reach(step)
        if (run.limit?.()) return undefined
        const held = await gateStart(host, step, canStart, preflight)
        if (held === undefined && assigns(host, step, canStart)) boundary.assigned()
        return held
      },
      approval,
      inFlight,
    })
    await boundary.save(found.held !== undefined)
    return found
  })
}

const assigns = (
  host: WorkflowHost,
  step: StepLaunch,
  canStart: ((step: StepLaunch) => boolean) | undefined,
) =>
  host.assignCard !== undefined &&
  !fanoutOrBlocked(step, canStart) &&
  (assignmentAtStart(step) ?? 'none') !== 'none'

/** The next step, reporting every step passed over because its `when` did not match. */
export async function advanceStep(
  host: WorkflowHost,
  run: RunDirectory,
  canStart?: (step: StepLaunch) => boolean,
  options: {
    approval?: string | undefined
    preflight?: (step: StepLaunch) => Promise<void>
    /** Top-level steps this process has launched and not yet recorded. */
    inFlight?: readonly string[]
  } = {},
) {
  const found = await nextAtBoundary(host, run, canStart, options)
  for (const { id, kind, decision } of found.skipped ?? [])
    host.report?.({
      step: id,
      kind,
      state: 'skipped',
      summary: 'skipped: when did not match',
      ...(decision !== undefined && { detail: formatDecision(decision) }),
    })
  if (await skipEmptyAny(host, run, found.ready)) return advanceStep(host, run, canStart, options)
  return reportStop(host, found)
}

export function reportStop(host: WorkflowHost, found: Awaited<ReturnType<typeof next>>) {
  const { held, blocked } = found
  const event =
    held !== undefined ? heldEvent(held) : blocked !== undefined ? blockedEvent(blocked) : undefined
  if (event !== undefined) host.report?.(event)
  return { ...found, state: held !== undefined ? ('skipped' as const) : found.run, event }
}

/** Before a launch: the step may start, and the card's assignment is taken. A summary holds the step. */
export async function gateStart(
  host: WorkflowHost,
  step: StepLaunch,
  canStart: ((step: StepLaunch) => boolean) | undefined,
  preflight: ((step: StepLaunch) => Promise<void>) | undefined,
): Promise<string | undefined> {
  if (fanoutOrBlocked(step, canStart)) return undefined
  await preflight?.(step)
  const assignment = assignmentAtStart(step)
  return assignment === undefined ? undefined : host.assignCard?.(assignment)
}

export function heldEvent(held: SkippedStep & { readonly summary: string }): StepEvent {
  return {
    step: held.id,
    kind: held.kind,
    state: 'skipped',
    summary: held.summary,
    reason: 'card-held',
  }
}

export function blockedEvent(blocked: SkippedStep & { readonly detail: string }): StepEvent {
  return {
    step: blocked.id,
    kind: blocked.kind,
    state: 'failed',
    summary: 'could not evaluate when',
    reason: 'card-status-unavailable',
    detail: blocked.detail,
  }
}

export async function emitStep(host: WorkflowHost, event: StepEvent): Promise<void> {
  if (event.state !== 'skipped') await host.transition?.(event)
  host.report?.(event)
}

export function implementationLaunch(host: WorkflowHost, step: StepLaunch): StepLaunch {
  const delegates = host.assignCard === undefined
  const { assignment } = step
  const options = { ...step.with }
  if (!delegates || assignment?.value === 'unassign') {
    options['assignee'] = 'none'
  } else if (assignment !== undefined && assignment.source !== 'default') {
    // Omitting the option uses the skill's claim without overriding an existing owner.
    if (assignment.value === 'me') delete options['assignee']
    else options['assignee'] = assignment.value
  }
  return {
    ...step,
    with: {
      ...options,
      ...(host.transition !== undefined && {
        'board-state': delegates ? (step.startState ?? 'none') : 'managed',
      }),
    },
  }
}

export async function startStep(
  host: WorkflowHost,
  run: RunDirectory,
  step: StepLaunch,
): Promise<StepLaunch> {
  if (step.exhaustedFault !== undefined) return step
  // #918: a waiting host drops it after the wait; any other starts the attempt now.
  if (host.backoff === undefined) await serialized(run, () => saveWait(run, step.id, undefined))
  const implementing = step.kind === 'implement' && step.pendingSuccess === undefined
  const launch = implementing ? implementationLaunch(host, step) : step
  // The skill that claims the card also applies its start state before doing work.
  if (implementing && host.assignCard === undefined) {
    host.report?.({
      ...starting(step),
      ...(step.assignment?.value === 'unassign' && {
        summary:
          'Warning: unassign requires the assignCard host hook. Leaving assignment unchanged.',
      }),
    })
  } else await emitStep(host, starting(step))
  return launch
}

export async function endStep(
  host: WorkflowHost,
  step: StepLaunch,
  { status, summary, reason, detail }: StepExecutionResult,
): Promise<StepEvent> {
  const event: StepEvent = {
    step: step.id,
    kind: step.kind,
    state: status,
    summary,
    ...(reason !== undefined && { reason }),
    ...(detail !== undefined && { detail }),
  }
  await emitStep(host, event)
  if (step.uses === RESOLVE_CONFLICTS && status === 'ok') {
    try {
      if (!host.commentOnCard) throw new Error('the host does not support card comments')
      await host.commentOnCard({
        card: String(step.inputs['card']),
        marker: `<!-- pair:workflow-resolution ${step.inputs['gatedHead']} -->`,
        body: summary,
      })
    } catch (error) {
      host.warn?.(`${step.id}: resolution comment was not written (${String(error)})`)
    }
  }
  return event
}
