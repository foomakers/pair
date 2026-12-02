import { untilStep, type Step } from '../grammar'
import { mergeOutputs } from './outputs'
import { childSettled, explicitEscalation, pausesForProcess } from './settle'
import { supervisorAction } from './supervise'
import {
  type Advance,
  type LoopPromptContext,
  type Progress,
  type RunDirectory,
  type RunStateFile,
  type StepRecord,
  type UntilEvaluator,
  executionHistory,
  executionOf,
} from './types'

export function observeExhaustion(run: RunDirectory, { exhaustion }: Progress): void {
  if (exhaustion !== undefined) run.observeOutcome?.(exhaustion)
}

export function exhaustLoop(
  { state, outer, outputs }: Pick<Advance, 'state' | 'outer' | 'outputs'>,
  { steps, loops }: Progress,
  loop: NonNullable<RunStateFile['loops']>[string],
  condition: boolean,
): Progress {
  const outerId = outer.id
  const reason = condition ? 'loop-condition' : 'loop-max'
  const summary = condition
    ? `loop ${outerId} matched an escalation condition`
    : `loop ${outerId} reached ${loop.max} rounds`
  const rule = explicitEscalation(outer, 'exhausted')
  return {
    steps: {
      ...steps,
      [outerId]: {
        state: 'exhausted',
        round: loop.round,
        outputs: mergeOutputs(loop.untilResult, state.latest, outputs),
        reason,
        summary,
      },
    },
    loops: { ...loops, [outerId]: { ...loop, exhausted: true } },
    exhaustion: {
      id: outerId,
      status: 'exhausted',
      round: loop.round,
      reason,
      summary,
      ...(rule !== undefined && { rule }),
    },
  }
}

/** The round is over and the loop goes on: max stops it, otherwise the children run again. */
export function closeRound(
  { state, outer, outputs }: Advance,
  { steps, loops }: Progress,
  condition = false,
): Progress {
  const outerId = outer.id
  const loop = loops?.[outerId]
  if (loop === undefined) throw new Error(`run-state-unreadable: loop ${outerId} has no round`)
  if (condition || loop.round >= loop.max)
    return exhaustLoop({ state, outer, outputs }, { steps, loops }, loop, condition)

  return {
    steps: {
      ...steps,
      ...Object.fromEntries(
        (outer.steps ?? []).map(child => [
          `${outerId}/${child.id}`,
          {
            state: 'pending' as const,
            executions: 0,
            ...executionHistory(steps[`${outerId}/${child.id}`]),
          },
        ]),
      ),
    },
    loops: { ...loops, [outerId]: { ...loop, round: loop.round + 1 } },
  }
}

export function withLoopResult(
  { state, outer, child, outputs }: Advance,
  saved: StepRecord | undefined,
  settled: boolean,
): RunStateFile['loops'] {
  const loop = state.loops?.[outer.id]
  if (loop === undefined) return state.loops
  return {
    ...state.loops,
    [outer.id]: {
      ...loop,
      ...(child.id === untilStep(outer) && { untilResult: outputs }),
      ...(settled &&
        saved?.outputs !== undefined && {
          lastChild: { id: child.id, round: loop.round, ...executionOf(saved) },
        }),
    },
  }
}

export async function evaluateConditions(
  until: Exclude<Step['until'], string | undefined>,
  context: Omit<LoopPromptContext, 'prompt'>,
  evaluate: UntilEvaluator | undefined,
) {
  for (const clause of until.condition) {
    if ('when' in clause) {
      const { output, equals } = clause.when
      const value = output === 'status' ? context.current.status : context.current.outputs[output]
      if (value !== undefined && Object.is(value, equals)) return clause.do
    } else {
      if (evaluate === undefined)
        throw new Error('loop-condition: this host cannot evaluate prompts')
      const answer = await evaluate({ ...context, prompt: clause.prompt })
      if (typeof answer !== 'boolean')
        throw new Error('loop-condition: expected a boolean decision')
      if (answer) return clause.do
    }
  }
  return undefined
}

/** A loop child finished: the loop is done, loops back to the next round, or stops. */
export async function advanceLoop(
  a: Advance,
  recorded: Record<string, StepRecord>,
  evaluate: UntilEvaluator | undefined,
): Promise<Progress> {
  const { outer, child, status } = a
  const settled = childSettled(child, recorded[`${outer.id}/${child.id}`]?.state)
  const loops = withLoopResult(a, recorded[`${outer.id}/${child.id}`], settled)
  const progress: Progress = { steps: recorded, loops }
  if (!settled) return progress
  if (child.id === untilStep(outer)) return advanceUntil(a, progress, evaluate)
  if (
    status === 'failed' &&
    recorded[`${outer.id}/${child.id}`]?.state !== 'skipped' &&
    explicitEscalation(child, status) === undefined
  )
    return closeRound(a, progress)
  return advanceChild(a, progress)
}

export function advanceChild(a: Advance, progress: Progress): Progress {
  return a.outer.steps?.at(-1)?.id === a.child.id ? closeRound(a, progress) : progress
}

export async function observeUntil(
  { state, status, outputs }: Advance,
  loop: NonNullable<RunStateFile['loops']>[string],
  extended: Exclude<Step['until'], string>,
  evaluate: UntilEvaluator | undefined,
) {
  const current = { round: loop.round, status, outputs }
  const history = loop.untilHistory ?? []
  const decision = extended
    ? await evaluateConditions(
        extended,
        { current, history: history.slice(loop.untilHistoryOffset), inputs: state.latest ?? {} },
        evaluate,
      )
    : status === 'ok'
      ? 'complete'
      : undefined
  return {
    decision,
    observed: {
      ...loop,
      untilResult: outputs,
      ...(extended && { untilHistory: [...history, current] }),
    },
  }
}

export async function advanceUntil(
  a: Advance,
  progress: Progress,
  evaluate: UntilEvaluator | undefined,
): Promise<Progress> {
  const { state, outer, outputs } = a
  const loop = progress.loops?.[outer.id]
  if (loop === undefined) throw new Error(`run-state-unreadable: loop ${outer.id} has no round`)
  const extended = typeof outer.until === 'object' ? outer.until : undefined
  const { decision, observed } = await observeUntil(a, loop, extended, evaluate)
  progress.loops = { ...progress.loops, [outer.id]: observed }
  if (decision === 'escalate') return closeRound(a, progress, true)
  if (decision === 'complete')
    return {
      ...progress,
      steps: {
        ...progress.steps,
        [outer.id]: { state: 'ok', outputs: mergeOutputs(state.latest, outputs) },
      },
    }
  if ((extended || loop.validationReturn) && loop.round >= loop.max) return closeRound(a, progress)
  return advanceChild(a, progress)
}

export function stopKilledLoop(
  progress: Progress,
  action: string | undefined,
  outer: Step | undefined,
) {
  if (action === 'kill' && outer?.kind === 'loop')
    progress.steps[outer.id] = { state: 'failed', reason: 'supervisor-kill' }
}

export function shouldAdvanceLoop(
  reason: string | undefined,
  childId: string | undefined,
  outer: Step | undefined,
  action: ReturnType<typeof supervisorAction>,
) {
  return (
    (!action || action === 'continue') &&
    !pausesForProcess(reason) &&
    childId !== undefined &&
    outer?.kind === 'loop'
  )
}
