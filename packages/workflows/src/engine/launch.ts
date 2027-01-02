import { join } from 'node:path'
import { cardStateOf, cardStateToConfirm, type Step, type Workflow } from '../grammar'
import { interactiveOf, kindOf } from '../kinds'
import { assignmentOf } from './configuration'
import { chargeFix, chargeReturn, exhaustedFault, reservedRetry } from './fault'
import { exhaustLoop, observeExhaustion } from './loop'
import { declaredInputs, inputsBefore, mergeOutputs } from './outputs'
import { alignmentConflict } from './review'
import {
  fallbackOf,
  haltFor,
  interruptedOf,
  launches,
  loopChild,
  loopRound,
  pendingOf,
  pendingResultOf,
  pick,
  retryBoardStatusOf,
  stagedExecutionOf,
  stepSettled,
} from './settle'
import { requireState, resultDir, writeState } from './store'
import type { RunLimitStop } from './limits'
import {
  type ContextSource,
  type LaunchCheck,
  type LaunchContext,
  type LaunchControl,
  type NextLaunch,
  type RunDirectory,
  type RunStateFile,
  type StepLaunch,
  type StepRecord,
  executionHistory,
  executionOf,
} from './types'

export const gatesOf = (step: Step) => (step.gates ? { gates: step.gates } : {})

export const agentOptionsOf = (step: Step) => ({
  ...(step.args !== undefined && { args: step.args }),
  ...(step['timeout-minutes'] !== undefined && { timeoutMinutes: step['timeout-minutes'] }),
  ...(step.retries !== undefined && { retries: step.retries }),
  ...(step.context !== undefined && { context: step.context }),
  ...(step.prompt?.text !== undefined && {
    prompt: { text: step.prompt.text, at: step.prompt.at },
  }),
  ...(step.script !== undefined && { script: step.script }),
})

export const boardStatesOf = (step: Step) => {
  const confirmState = cardStateToConfirm(step)
  const transition = cardStateOf(step)
  return {
    ...(step.kind === 'implement' &&
      transition?.when === 'start' && {
        startState: transition.state,
      }),
    ...(confirmState !== undefined && { confirmState }),
  }
}

export const replayAttemptOf = (state: RunStateFile): number | undefined => {
  if (!state.replay) return undefined
  const from = state.replay.from
  return (
    state.steps[from]?.executions ??
    Object.entries(state.steps).find(([id]) => id.startsWith(`${from}/`))?.[1].executions
  )
}

export const replayLaunch = (state: RunStateFile) => {
  const replayAttempt = replayAttemptOf(state)
  return replayAttempt === undefined ? {} : { replayAttempt }
}
export const launchControl = (value: LaunchCheck | LaunchControl | undefined): LaunchControl =>
  typeof value === 'function' ? { check: value } : (value ?? {})

export const supervisorPromptOf = (saved?: StepRecord) =>
  saved?.supervisorPrompt ? { supervisorPrompt: saved.supervisorPrompt } : {}

export const withSupervisorPrompt = (candidate: StepLaunch, saved?: StepRecord): StepLaunch =>
  saved?.supervisorPrompt
    ? {
        ...candidate,
        prompt: {
          text: [candidate.prompt?.text, saved.supervisorPrompt].filter(Boolean).join('\n\n'),
          at: candidate.prompt?.at ?? 'after',
        },
      }
    : candidate

function chargeLaunch(
  run: RunDirectory,
  state: RunStateFile,
  step: StepLaunch,
  loop?: { id: string; round: number },
) {
  if (reservedRetry(state.steps[step.id])) return {}
  return { ...chargeReturn(run, state, step.id, loop), ...chargeFix(state, step.kind, loop) }
}

async function launchStop(
  run: RunDirectory,
  launch: StepLaunch,
  check?: LaunchCheck,
): Promise<NextLaunch | undefined> {
  const summary = await check?.(launch)
  // Selection, conditions and assignment may have awaited external reads.
  const limit = run.limit?.()
  if (limit) return { ready: [], run: 'parked', limit }
  const { id, kind } = launch
  if (summary !== undefined) return { ready: [], run: 'running', held: { id, kind, summary } }
  return undefined
}

export async function reserveLaunch(
  run: RunDirectory,
  { state, check }: LaunchContext,
  candidate: StepLaunch,
  loop?: { id: string; round: number },
): Promise<NextLaunch> {
  const { id, attempt, round } = candidate
  const saved = state.steps[id]
  const launch = withSupervisorPrompt(
    { ...candidate, ...interruptedOf(saved), ...pendingResultOf(saved) },
    saved,
  )
  const fault = exhaustedFault(saved, launch.retries)
  if (fault !== undefined)
    return { ready: [{ ...launch, attempt: fault.attempt, exhaustedFault: fault }], run: 'running' }
  const stopped = await launchStop(run, launch, check)
  if (stopped) return stopped
  const remainingRetries = saved?.remainingRetries ?? launch.retries
  await writeState(run, {
    ...state,
    ...chargeLaunch(run, state, candidate, loop),
    steps: {
      ...state.steps,
      ...(loop !== undefined && { [loop.id]: { state: 'running' as const, round: loop.round } }),
      [id]: {
        state: 'running',
        ...executionHistory(saved),
        executions: attempt,
        ...(remainingRetries !== undefined && { remainingRetries }),
        ...(round !== undefined && { round }),
        ...pendingOf(launch),
        ...pendingResultOf(launch),
        ...retryBoardStatusOf(launch),
        ...stagedExecutionOf(state.steps[id]),
        ...fallbackOf(saved),
        ...supervisorPromptOf(saved),
      },
    },
  })
  run.emit?.({ event: 'step-start', step: id })
  return { ready: [launch], run: 'running' }
}

function fixLimitReached(state: RunStateFile, step: Step, child: Step): boolean {
  const loop = state.loops?.[step.id]
  return (
    child.kind === 'fix' &&
    Boolean(loop?.validationReturn) &&
    !reservedRetry(state.steps[loopChild(state, step).id]) &&
    (loop?.fixLaunches ?? 0) >= (loop?.max ?? 0) - 1
  )
}

function rollbackLaunch(
  state: RunStateFile,
  step: StepLaunch,
  parent: string,
  loop: NonNullable<RunStateFile['loops']>[string] | undefined,
) {
  const returns = state.returns?.[step.id]
  return {
    ...(returns && { returns: { ...state.returns, [step.id]: returns - 1 } }),
    ...(step.kind === 'fix' &&
      loop?.validationReturn &&
      loop.fixLaunches && {
        loops: { ...state.loops, [parent]: { ...loop, fixLaunches: loop.fixLaunches - 1 } },
      }),
  }
}

/** Return only this launch's reservation. Other steps may have finished in parallel. */
export async function parkLaunch(run: RunDirectory, step: StepLaunch, stop: RunLimitStop) {
  const { id } = step
  const state = requireState(run)
  const saved = state.steps[id]
  if (saved?.state !== 'running') return
  const parent = id.split('/')[0]!
  const loop = state.loops?.[parent]
  const rollback = reservedRetry(saved) ? {} : rollbackLaunch(state, step, parent, loop)
  await writeState(run, {
    ...state,
    ...rollback,
    steps: {
      ...state.steps,
      [id]: {
        ...saved,
        state: 'pending',
        interrupted: true,
        reason: stop.reason,
        ...pendingResultOf(stop),
      },
    },
  })
}

export async function exhaustedFixLaunch(
  run: RunDirectory,
  state: RunStateFile,
  step: Step,
  child: Step,
): Promise<NextLaunch | undefined> {
  const loop = state.loops?.[step.id]
  if (!fixLimitReached(state, step, child) || !loop) return undefined
  const progress = exhaustLoop(
    { state, outer: step, outputs: state.latest ?? {} },
    { steps: { ...state.steps }, loops: state.loops },
    loop,
    false,
  )
  await writeState(run, {
    ...state,
    steps: progress.steps,
    ...(progress.loops && { loops: progress.loops }),
  })
  observeExhaustion(run, progress)
  return { ready: [], run: haltFor(step, 'exhausted', 'loop-max') ?? 'parked' }
}

/** Launches the next loop child if its launch check passes. */
export async function nextInLoop(
  run: RunDirectory,
  context: LaunchContext,
  workflow: Workflow,
  step: Step,
): Promise<NextLaunch> {
  const { state } = context
  const { child, id } = loopChild(state, step)
  const exhausted = await exhaustedFixLaunch(run, state, step, child)
  if (exhausted !== undefined) return exhausted
  const attempt = launches(state, id)
  const round = state.loops?.[step.id]?.round ?? 1
  const saved = state.steps[id]
  const pending = { ...pendingOf(saved), ...retryBoardStatusOf(saved) }
  const assignment = assignmentOf(workflow, { ...child, id }, run)

  const launch: StepLaunch = {
    id,
    kind: child.kind,
    uses: child.skill ?? kindOf(child.kind).defaultSkill ?? '',
    interactive: interactiveOf(child),
    with: child.with ?? {},
    ...gatesOf(child),
    ...agentOptionsOf(child),
    ...boardStatesOf(child),
    ...pending,
    ...assignment,
    ...linearContext(
      run,
      child,
      () =>
        loopPredecessor(state, step, child) ??
        (round === 1 ? linearPredecessor(workflow, state, step) : undefined),
    ),
    inputs: {
      ...pick(mergeOutputs(inputsBefore(step, workflow.steps, state), state.latest), child.kind),
      ...declaredInputs(
        child,
        state,
        mergeOutputs(inputsBefore(step, workflow.steps, state), state.latest),
      ),
    },
    ...contractOf(child),
    attempt,
    round,
    ...replayLaunch(state),
  }
  return reserveLaunch(run, context, launch, { id: step.id, round })
}

export function loopPredecessor(
  state: RunStateFile,
  step: Step,
  before?: Step,
): ContextSource | undefined {
  const loop = state.loops?.[step.id]
  if (loop === undefined) return undefined
  const children = step.steps ?? []
  const last = loop.lastChild
  if (last !== undefined) {
    const child = children.find(one => one.id === last.id)
    if (child !== undefined) return { ...last, id: `${step.id}/${child.id}`, kind: child.kind }
  }

  // Older runs may only have the results of children completed in the current round.
  const earlier = before === undefined ? children : children.slice(0, children.indexOf(before))
  const completed = [...earlier].reverse().find(({ id }) => {
    const saved = state.steps[`${step.id}/${id}`]
    return saved?.round === loop.round && saved.outputs !== undefined
  })
  if (completed === undefined) return undefined
  const id = `${step.id}/${completed.id}`
  return { id, kind: completed.kind, round: loop.round, ...executionOf(state.steps[id]!) }
}

export function linearPredecessor(
  workflow: Workflow,
  state: RunStateFile,
  step: Step,
): ContextSource | undefined {
  const earlier = workflow.steps.slice(0, workflow.steps.indexOf(step)).reverse()
  for (const predecessor of earlier) {
    const { id, kind } = predecessor
    const saved = state.steps[id]
    if (saved?.outputs === undefined) continue
    if (kind !== 'loop') return { id, kind, ...executionOf(saved) }
    const child = loopPredecessor(state, predecessor)
    if (child !== undefined || (loopRound(state, predecessor) ?? 1) > 1) return child
  }
  return undefined
}

export function linearContext(
  run: RunDirectory,
  step: Step,
  source: () => ContextSource | undefined,
) {
  if (step.kind === 'loop' || (step.context ?? kindOf(step.kind).defaultContext) === 'fresh')
    return {}
  const predecessor = source()
  if (predecessor === undefined) return {}
  const previousAgent =
    step.context === 'resume' &&
    predecessor.kind !== 'loop' &&
    kindOf(predecessor.kind).host !== true
      ? { previousAgent: executionOf(predecessor) }
      : {}
  const path = join(resultDir(run, predecessor.id, predecessor.round), 'handoff.md')
  if (!run.files.existsSync(path)) return previousAgent
  // runs saved before #874 keep raw backticks, which the next step rejects
  const handoff = run.files.readFileSync(path).replaceAll('`', "'")
  return { ...previousAgent, ...(handoff.trim() !== '' && { handoff }) }
}

/** The `inputs` and `outputs` a step declares, carried to whoever checks its launch and result. */
const contractOf = (step: Step): Pick<StepLaunch, 'contract'> =>
  step.inputs === undefined && step.outputs === undefined
    ? {}
    : {
        contract: {
          ...(step.inputs && { inputs: step.inputs }),
          ...(step.outputs && { outputs: step.outputs }),
        },
      }

export function inFanoutGroup(root: Step, member: Step): boolean {
  const group = root['each-group']
  return group === undefined ? member.id === root.id : member.id.startsWith(`${group}/`)
}

export function fanoutOf(
  state: RunStateFile,
  workflow: Workflow,
  step: Step,
): Pick<StepLaunch, 'each'> {
  if (step.each !== 'cards' || state.fanoutChild === step.id) return {}
  return {
    each: {
      cards: (inputsBefore(step, workflow.steps, state)['cards'] as string[] | undefined) ?? [],
      ...(step['each-group'] && {
        steps: workflow.steps
          .filter(candidate => inFanoutGroup(step, candidate))
          .map(candidate => candidate.id),
      }),
    },
  }
}

export function plainLaunch(
  state: RunStateFile,
  workflow: Workflow,
  step: Step,
  run?: RunDirectory,
): StepLaunch {
  if (step.kind === 'loop') throw new Error('loop is not directly launchable')
  const attempt = launches(state, step.id)
  const replayAttempt = replayAttemptOf(state)
  const saved = state.steps[step.id]
  const kind = kindOf(step.kind)
  const conflict = alignmentConflict(state, step)
  return {
    id: step.id,
    kind: step.kind,
    ...fanoutOf(state, workflow, step),
    uses: step.skill ?? kind.defaultSkill ?? '',
    interactive: interactiveOf(step),
    with: step.with ?? {},
    ...gatesOf(step),
    ...agentOptionsOf(step),
    ...boardStatesOf(step),
    ...pendingOf(saved),
    ...retryBoardStatusOf(saved),
    ...assignmentOf(workflow, step, run),
    // The resolver receives structured facts. The same paths as one prose token can exceed the host limit.
    ...(conflict
      ? { context: 'fresh' as const }
      : run !== undefined &&
        linearContext(run, step, () => linearPredecessor(workflow, state, step))),
    inputs: {
      ...pick(inputsBefore(step, workflow.steps, state), step.kind),
      ...declaredInputs(step, state, inputsBefore(step, workflow.steps, state)),
      ...(conflict && { alignmentFacts: conflict }),
    },
    ...contractOf(step),
    attempt,
    ...(replayAttempt !== undefined && { replayAttempt }),
  }
}

/** The previously started, final merge can finish closure without reopening prior steps or their conditions. */
export function pendingMergeClosure(
  workflow: Workflow,
  state: RunStateFile,
): StepLaunch | undefined {
  const steps = workflow.steps
  const merge = steps.at(-1)
  if (merge?.kind !== 'merge') return undefined
  const saved = state.steps[merge.id]
  if (saved?.state !== 'failed' && !interruptedOf(saved).interrupted) return undefined
  if (!steps.slice(0, -1).every(step => stepSettled(step, state.steps[step.id]?.state)))
    return undefined
  return plainLaunch(state, workflow, merge)
}
