import { type KindName, type Step, type When, type Workflow } from '../grammar'
import { cardFilter, judgeTrace, operatorOf, splitRef, type Verdict } from '../grammar/when'
import {
  cardFact,
  decisionFor,
  decisionTree,
  outputFact,
  skipReason,
  type DecisionNode,
  type WhenDecision,
} from './decision'
import { effectiveSelection, matches, type CardFacts } from '../select'
import { withoutWait } from './backoff'
import { exhaustedFault, reservedRetry } from './fault'
import { launchControl, nextInLoop, plainLaunch, reserveLaunch } from './launch'
import { advanceLoop, observeExhaustion } from './loop'
import { workflowInputs } from './outputs'
import { exhaustedResolution } from './review'
import {
  awaitingTransition,
  dependenciesSettled,
  finalState,
  haltedRun,
  loopChild,
  seen,
  stepSettled,
  stoppedApproval,
  topLevelId,
} from './settle'
import { frozenWorkflow, migrateStateStatuses, requireState, writeState } from './store'
import { saveWithSupervisedExhaustion } from './supervise'
import {
  type LaunchCheck,
  type LaunchControl,
  type NextLaunch,
  type Progress,
  type ReadCardFacts,
  type RunDirectory,
  type RunStateFile,
  type SkippedStep,
  type StepRecord,
  executionHistory,
} from './types'

/**
 * The steps to launch now and the state of the run. Linear: at most one step is ready, and it is
 * written `running` before it is returned, so an interrupted launch is visible on disk. A launch
 * check that returns a reason leaves the step untouched and resumable.
 */
export async function next(
  run: RunDirectory,
  card?: ReadCardFacts,
  skipped: SkippedStep[] = [],
  control?: LaunchCheck | LaunchControl,
): Promise<
  NextLaunch & {
    readonly skipped?: readonly SkippedStep[]
    /** The condition needs an unavailable fact. The stored step remains unchanged. */
    readonly blocked?: SkippedStep & { readonly detail: string }
  }
> {
  const state = await migrateStateStatuses(run, requireState(run))
  const workflow = frozenWorkflow(run)
  const { steps } = workflow
  const { check, approval, inFlight: flying = [] } = launchControl(control)
  const inFlight = new Set([...flying].map(id => topLevelId(id, steps)))
  if (approval !== undefined && stoppedApproval(workflow, state) !== approval)
    throw new Error('The workflow must be parked at the approval step shown in the session')
  const pending = steps.filter(one => !stepSettled(one, state.steps[one.id]?.state))
  const closed = closedRun({ state, steps, pending, inFlight, approval })
  if (closed !== undefined) return { ...closed, ...seen(skipped) }
  const limit = run.limit?.()
  if (limit) return { ready: [], run: 'parked', limit, ...seen(skipped) }
  const step = pending.find(one => !inFlight.has(one.id) && dependenciesSettled(one, steps, state))
  if (step === undefined) return { ready: [], run: 'running', ...seen(skipped) }
  const context = { run, card, state, workflow, check, approval, inFlight, pending, skipped }
  return launchStep(context, step)
}

export interface StepContext {
  readonly run: RunDirectory
  readonly card: ReadCardFacts | undefined
  readonly state: RunStateFile
  readonly workflow: Workflow
  readonly check: LaunchCheck | undefined
  readonly approval: string | undefined
  readonly inFlight: ReadonlySet<string>
  readonly pending: readonly Step[]
  readonly skipped: readonly SkippedStep[]
}

/** Launch the ready step, or pass it over or stop the run on what its `when` and returns say. */
export async function launchStep(context: StepContext, step: Step): ReturnType<typeof next> {
  const { run, card, state, workflow, check, approval, inFlight, pending, skipped } = context
  const condition = await checkWhen(run, { state, workflow }, step, card)
  if (condition?.passed) return launchStep({ ...context, state: condition.state! }, step)
  if (condition?.error !== undefined)
    return {
      ready: [],
      run: 'failed',
      blocked: { ...condition.step, detail: condition.error },
      ...seen([...skipped]),
    }
  if (condition !== undefined)
    return next(run, card, condition.entered ? [...skipped] : [...skipped, condition.step], {
      check,
      approval,
      inFlight,
    })
  const exhausted = await stopExhaustedReturn(run, state, step)
  if (exhausted !== undefined) return { ready: [], run: exhausted, ...seen([...skipped]) }
  const launched = await launchNext(run, { state, check, approval }, workflow, step)
  if (launched.ready.length === 0) return { ...launched, ...seen([...skipped]) }
  const siblings = await withSiblings(run, card, launched, {
    check,
    approval,
    state,
    steps: workflow.steps,
    pending,
    inFlight,
  })
  return { ...siblings, ...seen([...skipped, ...(siblings.skipped ?? [])]) }
}

/** The run's outcome while no step may launch: finished, or stopped by a settled step. */
export function closedRun({
  state,
  steps,
  pending,
  inFlight,
  approval,
}: {
  readonly state: RunStateFile
  readonly steps: readonly Step[]
  readonly pending: readonly Step[]
  readonly inFlight: ReadonlySet<string>
  readonly approval: string | undefined
}): NextLaunch | undefined {
  if (pending.length === 0) return { ready: [], run: finalState(state, steps) }
  // Only a step whose needs have settled can stop the run: the steps behind it have not started.
  const halted = haltedRun(
    state,
    pending.filter(one => dependenciesSettled(one, steps, state)),
    approval,
  )
  if (halted === undefined) return undefined
  return { ready: [], run: inFlight.size > 0 ? 'running' : halted }
}

export interface SiblingContext {
  readonly check: LaunchCheck | undefined
  readonly approval: string | undefined
  readonly state: RunStateFile
  readonly steps: readonly Step[]
  readonly pending: readonly Step[]
  readonly inFlight: ReadonlySet<string>
}

/** Another step ready now launches with this one, on the same state: a launch settles nothing. */
export async function withSiblings(
  run: RunDirectory,
  card: ReadCardFacts | undefined,
  launched: NextLaunch,
  context: SiblingContext,
): Promise<NextLaunch & { readonly skipped?: readonly SkippedStep[] }> {
  const { check, approval, state, steps, pending, inFlight } = context
  // A loop child launches under its loop: in-flight is tracked by top-level step.
  const launching = [...inFlight, ...launched.ready.map(launch => topLevelId(launch.id, steps))]
  const anotherReady = pending.some(
    one => !launching.includes(one.id) && dependenciesSettled(one, steps, state),
  )
  if (!anotherReady) return launched
  const siblings = await next(run, card, [], { check, approval, inFlight: launching })
  return {
    ...launched,
    ready: [...launched.ready, ...siblings.ready],
    run: siblings.ready.length > 0 ? 'running' : launched.run,
    ...(siblings.skipped !== undefined && { skipped: siblings.skipped }),
    ...(siblings.blocked !== undefined && { blocked: siblings.blocked }),
  }
}

export async function launchNext(
  run: RunDirectory,
  context: Parameters<typeof nextInLoop>[1],
  workflow: Workflow,
  step: Step,
) {
  await run.waitForQuota?.()
  return step.kind === 'loop'
    ? nextInLoop(run, context, workflow, step)
    : reserveLaunch(run, context, plainLaunch(context.state, workflow, step, run))
}

function exhaustedReturn(state: RunStateFile, step: Step, route: NonNullable<Step['return']>) {
  const noProgress = state.unchangedReturns?.[step.id] === true
  if (!noProgress && (state.returns?.[step.id] ?? 0) < route.max) return undefined
  const unresolved = exhaustedResolution(state, step)
  const detail = noProgress
    ? { reason: 'return-unchanged', summary: `return ${step.id} made no progress` }
    : { reason: 'return-max', summary: `return ${step.id} reached ${route.max} attempts` }
  if (unresolved) detail.summary = unresolved
  return { detail, unresolved }
}
const returnToCheck = (state: RunStateFile, step: Step) =>
  reservedRetry(state.steps[step.id]) ? undefined : step.return

export async function stopExhaustedReturn(
  run: RunDirectory,
  state: RunStateFile,
  step: Step,
): Promise<'failed' | 'parked' | undefined> {
  const route = returnToCheck(state, step)
  if (route === undefined) return undefined
  const exhausted = exhaustedReturn(state, step, route)
  if (!exhausted) return undefined
  const { unresolved, detail } = exhausted
  const outcome = route['on-max'] === 'fail' ? 'failed' : 'blocked'
  await writeState(run, {
    ...state,
    steps: {
      ...state.steps,
      [step.id]: {
        ...state.steps[step.id],
        state: outcome,
        ...detail,
      },
    },
  })
  if (unresolved)
    run.observeOutcome?.({
      id: step.id,
      status: outcome,
      ...detail,
      rule: { do: 'stop', comment: unresolved },
    })
  return outcome === 'blocked' ? 'parked' : 'failed'
}

const BOUNDS = {
  gt: (value: number, bound: number) => value > bound,
  gte: (value: number, bound: number) => value >= bound,
  lt: (value: number, bound: number) => value < bound,
  lte: (value: number, bound: number) => value <= bound,
}

/** What an output reference reads: the status of a step, or a declared output; absent when missing. */
function outputValue(ref: string, state: RunStateFile) {
  const { id, path } = splitRef(ref)
  const producer = state.steps[id]
  if (path.length === 1 && path[0] === 'status') {
    const status = producer?.state
    const settled = status !== undefined && !['pending', 'running', 'skipped'].includes(status)
    return { value: status, present: settled, none: ' has no outcome' }
  }
  const value = path.reduce<unknown>(
    (at, key) =>
      typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[key] : undefined,
    producer?.outputs,
  )
  return { value, present: value !== undefined, none: ' has no value' }
}

/** The verdict of one output predicate: a missing value (producer skipped or field absent) is unknown. */
export function outputVerdict(node: When, state: RunStateFile): Verdict {
  const ref = node.output!
  const { value, present, none } = outputValue(ref, state)
  const operator = operatorOf(node)!
  if (operator === 'exists')
    return { value: present === node.exists, reason: ref + (present ? ' has a value' : none) }
  if (!present) return { value: undefined, reason: ref + none }
  const reason = ref + ' is ' + JSON.stringify(value)
  if (operator === 'is')
    return { value: (Array.isArray(node.is) ? node.is : [node.is]).includes(value), reason }
  return {
    value:
      typeof value === 'number' ? BOUNDS[operator](value, node[operator] as number) : undefined,
    reason,
  }
}

/** The mismatch or unavailable fact preventing `when` from being true: false and unknown both skip. */
export async function whenFailure(
  when: When | undefined,
  state: RunStateFile,
  card: ReadCardFacts | undefined,
  tier: string | undefined,
): Promise<{ reason: string; unavailable?: true } | undefined> {
  return (await whenVerdict(when, state, card, tier))?.failure
}

/** The tree of a judged `when` and the failure that skips the step, if any. */
export async function whenVerdict(
  when: When | undefined,
  state: RunStateFile,
  card: ReadCardFacts | undefined,
  tier: string | undefined,
): Promise<{ tree: DecisionNode; failure?: { reason: string; unavailable?: true } } | undefined> {
  if (when === undefined) return undefined
  let unavailable: string | undefined
  const leafFacts = new Map<When, Pick<DecisionNode, 'card' | 'output'>>()
  const trace = await judgeTrace(when, async node => {
    if (node.output !== undefined) {
      const producer = state.steps[splitRef(node.output).id]
      const why = producer?.state === 'skipped' ? 'producer skipped' : 'field absent'
      leafFacts.set(node, { output: outputFact(node.output, outputValue(node.output, state), why) })
      return outputVerdict(node, state)
    }
    const filter = cardFilter(node)
    leafFacts.set(node, { card: cardFact(filter) })
    if (card === undefined) return { value: true, reason: 'no card facts' }
    const facts = await card(filter)
    if (
      facts.statusError !== undefined &&
      effectiveSelection(undefined, undefined, filter).needsStatus(facts)
    ) {
      unavailable ??= facts.statusError
      return { value: undefined, reason: facts.statusError }
    }
    return matches(filter, withPrRisk(facts, tier))
      ? { value: true, reason: 'card matches' }
      : { value: false, reason: 'card does not match ' + JSON.stringify(filter) }
  })
  const { verdict } = trace
  const tree = decisionTree(trace, leafFacts)
  if (verdict.value === true) return { tree }
  return {
    tree,
    failure:
      verdict.value === undefined && unavailable !== undefined
        ? { reason: unavailable, unavailable: true }
        : { reason: verdict.reason },
  }
}

export function withPrRisk(facts: CardFacts, tier: string | undefined): CardFacts {
  const family = facts.riskTagFamily === undefined ? 'risk' : facts.riskTagFamily
  if (tier === undefined || family === null) return facts
  const prefix = `${family}:`
  return {
    ...facts,
    labels: [...facts.labels.filter(label => !label.startsWith(prefix)), prefix + tier],
  }
}

export function riskTierFor(state: RunStateFile, workflow: Workflow, step: Step) {
  const risk = state.prRisk
  if (!risk) return undefined
  const inputs = workflowInputs(state, workflow, step)
  return risk.pr === inputs['pr'] && risk.head === inputs['head'] ? risk.tier : undefined
}

/** The running or waiting execution is the one being decided again; otherwise the next one. */
const decidedAttempt = (saved?: StepRecord) =>
  saved?.waitingForRetry?.attempt ??
  Math.max(1, (saved?.executions ?? 0) + (saved?.state === 'running' ? 0 : 1))

/** Where a `when` is judged: the step or loop child, its loop round and its execution number. */
function whenSlot(state: RunStateFile, step: Step) {
  const child = step.kind === 'loop' ? loopChild(state, step).child : undefined
  const target = child ?? step
  const id = child === undefined ? step.id : `${step.id}/${child.id}`
  const saved = state.steps[id]
  const round = state.loops?.[step.id]?.round
  const attempt = decidedAttempt(saved)
  return { target, id, saved, round, attempt }
}

/** The state with this decision added, replacing one of the same round and attempt (append-only). */
function withDecision(state: RunStateFile, decision: WhenDecision): RunStateFile {
  const kept = (state.decisions?.[decision.id] ?? []).filter(
    one => one.round !== decision.round || one.attempt !== decision.attempt,
  )
  return { ...state, decisions: { ...state.decisions, [decision.id]: [...kept, decision] } }
}

/** Why a member of a skipped include is skipped unevaluated: the include id and its decision. */
function includeSkip(state: RunStateFile, loop: string | undefined, { group }: Step) {
  if (group === undefined) return undefined
  const key = loop === undefined ? group : `${loop}/${group}`
  if (state.steps[key]?.state !== 'skipped') return undefined
  const decision = state.decisions?.[key]?.at(-1)
  const why = decision === undefined ? '' : ': ' + skipReason(decision)
  return { reason: `include ${group} did not match${why}`, decision }
}

/** A step waiting for a transition or out of retries keeps its record. */
const unchecked = (saved: StepRecord | undefined, { retries }: Step) =>
  awaitingTransition(saved) || exhaustedFault(saved, retries)

/** A loop child that was passed over or entered closes its turn like a finished step. */
async function closeTurn(
  run: RunDirectory,
  state: RunStateFile,
  [outer, child]: [Step, Step],
  steps: Record<string, StepRecord>,
) {
  const progress: Progress =
    outer.kind === 'loop' && outer !== child
      ? await advanceLoop(
          { state, outer, child, status: 'ok', outputs: {} },
          steps,
          run.evaluateUntil,
        )
      : { steps, loops: state.loops }
  await saveCheckedProgress(run, state, progress)
}

type Slot = ReturnType<typeof whenSlot> & { step: Step }
type Skip = { reason: string; decision?: WhenDecision | undefined }

/** Settles the step: `ok` when it enters an include, `skipped` with its reason otherwise. */
async function settle(run: RunDirectory, from: RunStateFile, slot: Slot, skip?: Skip) {
  const { step, target, id, saved } = slot
  const history = executionHistory(saved && withoutWait(saved))
  const record: StepRecord = skip
    ? {
        state: 'skipped',
        ...history,
        summary: 'skipped: when did not match',
        reason: skip.reason,
      }
    : { state: 'ok', ...history, summary: 'include entered' }
  await closeTurn(run, from, [step, target], { ...from.steps, [id]: record })
  const checked = { id, kind: target.kind as KindName }
  return skip
    ? { step: { ...checked, ...(skip.decision && { decision: skip.decision }) } }
    : { step: checked, entered: true as const }
}

/** The decision judged for this attempt: the tree of the condition and where it was judged. */
const decide = ({ id, round, attempt }: Slot, tree: DecisionNode): WhenDecision => ({
  id,
  ...(round !== undefined && { round }),
  attempt,
  outcome: tree.result,
  tree,
})

/** A true decision already stored for this attempt is read back, never recomputed (resume). */
const storedTrue = (state: RunStateFile, { id, round, attempt, target }: Slot) =>
  !target.entry && decisionFor(state.decisions, id, round, attempt)?.outcome === 'true'

/** Records the judged decision, then skips, enters an include, or lets the step launch. */
async function conclude(
  run: RunDirectory,
  state: RunStateFile,
  slot: Slot,
  { failure, tree }: NonNullable<Awaited<ReturnType<typeof whenVerdict>>>,
) {
  const { id, target } = slot
  const checked = { id, kind: target.kind as KindName }
  if (failure?.unavailable) return { step: checked, error: failure.reason }
  const decision = decide(slot, tree)
  const decided = withDecision(state, decision)
  if (failure) return settle(run, decided, slot, { reason: failure.reason, decision })
  if (target.entry) return settle(run, decided, slot)
  await writeState(run, decided)
  return { step: checked, state: decided, passed: true as const }
}

function skippedLoop(state: RunStateFile, step: Step) {
  const group = includeSkip(state, undefined, step)
  if (!group || step.kind !== 'loop') return undefined
  const slot = {
    ...whenSlot(state, step),
    step,
    target: step,
    id: step.id,
    saved: state.steps[step.id],
  }
  return { group, slot }
}

/**
 * Judges a step's `when` and records the decision. A mismatch skips the step (an include's members
 * with it); a true condition settles an include's entry step `ok`. An unavailable fact leaves it
 * eligible for retry.
 */
export async function checkWhen(
  run: RunDirectory,
  { state, workflow }: { state: RunStateFile; workflow: Workflow },
  step: Step,
  card: ReadCardFacts | undefined,
): Promise<
  | { step: SkippedStep; error?: string; passed?: true; entered?: true; state?: RunStateFile }
  | undefined
> {
  const wholeLoop = skippedLoop(state, step)
  if (wholeLoop) return settle(run, state, wholeLoop.slot, wholeLoop.group)
  const slot = { ...whenSlot(state, step), step }
  const { target, saved } = slot
  if (unchecked(saved, target)) return undefined
  const member =
    includeSkip(state, undefined, step) ??
    includeSkip(state, step.kind === 'loop' ? step.id : undefined, target)
  if (member) return settle(run, state, slot, member)
  // A decision already stored for this attempt is read back, never recomputed (resume).
  if (storedTrue(state, slot)) return undefined
  const judged = await whenVerdict(target.when, state, card, riskTierFor(state, workflow, step))
  return finishJudgement(run, state, slot, judged)
}

function finishJudgement(
  run: RunDirectory,
  state: RunStateFile,
  slot: Slot,
  judged: Awaited<ReturnType<typeof whenVerdict>>,
) {
  if (judged === undefined)
    return slot.target.entry && slot.saved?.state !== 'ok' ? settle(run, state, slot) : undefined
  return conclude(run, state, slot, judged)
}

export async function saveCheckedProgress(
  run: RunDirectory,
  state: RunStateFile,
  progress: Progress,
) {
  await saveWithSupervisedExhaustion(run, state, progress, () =>
    writeState(run, {
      ...state,
      steps: progress.steps,
      ...(progress.loops !== undefined && { loops: progress.loops }),
    }),
  )
  observeExhaustion(run, progress)
}
