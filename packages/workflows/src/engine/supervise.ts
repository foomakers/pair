import { basename, join } from 'node:path'
import { AGENT_HOST_WRITES_UNVERIFIED } from '../diagnosis'
import { addressedSteps, type Step } from '../grammar'
import { type StepResult } from '../kinds'
import { checkLaunch } from './limits'
import { frozenWorkflow, requireState, writeState } from './store'
import type { Progress, RunDirectory, RunStateFile, StepRecord, SupervisorEvent } from './types'

export function killedBySupervisor(entry: StepRecord): StepRecord {
  return { ...entry, state: 'failed', reason: 'supervisor-kill' }
}

export function isSupervisorKill(directive: unknown) {
  return (
    !!directive && typeof directive === 'object' && 'do' in directive && directive.do === 'kill'
  )
}

export async function saveWithSupervisedExhaustion(
  run: RunDirectory,
  state: RunStateFile,
  progress: Progress,
  persist: () => Promise<void>,
) {
  await persist()
  const { exhaustion } = progress
  if (!exhaustion) return
  const { id, reason, summary } = exhaustion
  const directive = await superviseOutcome(run, { ...state, steps: progress.steps }, id, {
    result: { status: 'blocked', reason, summary },
    trigger: 'exhausted',
  })
  if (!isSupervisorKill(directive)) return
  progress.steps[id] = killedBySupervisor(progress.steps[id]!)
  delete progress.exhaustion
  const committed = requireState(run)
  await writeState(run, { ...committed, steps: progress.steps })
}

export function supervisorReservation(
  runId: string,
  state: RunStateFile,
  step: string,
): SupervisorEvent['run'] {
  const { executions = 1, round } = state.steps[step] ?? {}
  return {
    id: runId,
    workflow: state.workflow.name,
    card: state.card,
    step,
    attempt: executions,
    ...(round !== undefined && { round }),
  }
}

export async function superviseOutcome(
  run: RunDirectory,
  state: RunStateFile,
  step: string,
  { result, trigger = result.status }: { result: StepResult; trigger?: string },
): Promise<unknown> {
  const workflow = frozenWorkflow(run)
  const proactive = await run.takeProactive?.()
  if (proactive !== undefined) return proactive
  if (!run.supervise || !workflow.supervisor?.on.includes(trigger)) return
  // An exhausted loop is already recorded and cannot be recovered. Other outcomes wait for a new start.
  const limit = trigger === 'exhausted' ? undefined : run.limit
  checkLaunch(limit)
  const path = join(run.dir, 'events.jsonl')
  const content = run.files.existsSync(path) ? run.files.readFileSync(path) : ''
  const history: unknown[] = content
    .split('\n')
    .filter(line => line.trim())
    .map(line => JSON.parse(line))
  const event: SupervisorEvent = {
    event: trigger,
    run: supervisorReservation(basename(run.dir), state, step),
    diagnosis: result,
    history,
  }
  await run.files.writeFile(
    path,
    `${content}${JSON.stringify({ event: event.event, run: event.run, diagnosis: event.diagnosis })}\n`,
  )
  const directive = await run.supervise(event)
  if (directive === undefined) checkLaunch(limit)
  else
    await run.files.writeFile(path, `${run.files.readFileSync(path)}${JSON.stringify(directive)}\n`)
  return directive
}

export function supervisorAction(
  directive: unknown,
  step: Step,
): 'retry' | 'continue' | 'park' | 'kill' | undefined {
  if (typeof directive !== 'object' || directive === null || !('do' in directive)) return
  if (directive.do === 'continue' && ['review', 'gate', 'approval'].includes(step.kind)) return
  const actions = {
    retry: 'retry',
    continue: 'continue',
    park: 'park',
    wait: 'retry',
    kill: 'kill',
  } as const
  return Object.hasOwn(actions, directive.do as PropertyKey)
    ? actions[directive.do as keyof typeof actions]
    : undefined
}

export function applySupervisorAction(
  progress: Progress,
  stepId: string,
  entry: StepRecord,
  { directive, step }: { directive: unknown; step: Step },
) {
  const action = supervisorAction(directive, step)
  if (action)
    progress.steps[stepId] = {
      ...entry,
      state: (
        { retry: 'pending', park: 'needs-decision', kill: 'failed', continue: 'skipped' } as const
      )[action],
      ...(action === 'park' && { summary: 'no answer', reason: 'no-answer' }),
      ...(action === 'kill' && { reason: 'supervisor-kill' }),
      ...(action === 'retry' &&
        typeof directive === 'object' &&
        directive !== null &&
        'prompt' in directive &&
        typeof directive.prompt === 'string' && {
          supervisorPrompt: directive.prompt,
        }),
    }
  return action
}

/** Recover a supervisor directive before reopening an interrupted step. */
export async function recoverSupervisorAction(
  run: RunDirectory,
  stepId: string,
  directive: unknown,
): Promise<boolean> {
  const state = requireState(run)
  const step = addressedSteps(frozenWorkflow(run)).find(candidate => candidate.id === stepId)
  const saved = state.steps[stepId]
  if (!step || !saved) return false
  // The directive answers the result a limit left pending.
  const entry = { ...saved }
  delete entry.pendingResult
  const progress: Progress = { steps: { ...state.steps }, loops: state.loops }
  const action = applySupervisorAction(progress, stepId, entry, { directive, step })
  if (!action || action === 'park') return false
  await writeState(run, { ...state, steps: progress.steps })
  return true
}

export function matchesSupervisorRun(
  run: RunDirectory,
  state: RunStateFile,
  identity: SupervisorEvent['run'],
) {
  return (
    identity.card === state.card &&
    identity.workflow === state.workflow.name &&
    identity.id === basename(run.dir)
  )
}

export function isWatchdogStall(previous: StepRecord | undefined, result: StepResult) {
  const fault = previous?.attempts?.at(-1)
  return result.status !== 'ok' && fault?.kind === 'idle' && fault.attempt === previous?.executions
}

export async function superviseStep(
  run: RunDirectory,
  state: RunStateFile,
  id: string,
  { result, recovered }: { result: StepResult; recovered?: unknown },
) {
  if (result.reason === AGENT_HOST_WRITES_UNVERIFIED) return
  if (recovered !== undefined) return recovered
  const supervisor = frozenWorkflow(run).supervisor
  // A watcher already got `stall` from the host when the idle timeout first fired.
  const trigger =
    isWatchdogStall(state.steps[id], result) &&
    supervisor?.mode !== 'watch' &&
    supervisor?.on.includes('stall')
      ? 'stall'
      : result.status
  return superviseOutcome(run, state, id, { result, trigger })
}
