import { addressedSteps, untilMax, type Edge, type Step, type Workflow } from '../grammar'
import { judge, type Verdict } from '../grammar/when'
import { findKind, stepKind } from '../kinds'
import { violations } from '../schema'
import { outputVerdict } from '../engine/next'
import type { RunStateFile } from '../engine/types'

export interface SimulatedStep {
  readonly id: string
  readonly verdict: 'run' | 'skipped' | 'unknown'
  /** The values that decided a skip or left the path unknown. */
  readonly reason?: string
  /** Rounds simulated for a mocked loop step. */
  readonly rounds?: number
}

export type Simulation =
  | { readonly steps: readonly SimulatedStep[]; readonly errors?: undefined }
  | { readonly errors: readonly string[] }

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The scenario `{ "<stepId>": result }`: a loop step's result is an array, one element per round. */
export function loadScenario(
  text: string,
): { readonly errors: readonly string[] } | { readonly mocks: Record<string, unknown> } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { errors: ['scenario is not JSON: ' + (error as Error).message] }
  }
  return isMap(parsed)
    ? { mocks: parsed }
    : { errors: ['scenario must be a JSON object of step ids'] }
}

/** Every dependency edge as a line: `from -> to (explicit|inferred|implicit)`. */
export const edgeLines = (edges: readonly Edge[]): string[] =>
  edges.map(edge => edge.from + ' -> ' + edge.to + ' (' + edge.source + ')')

function checkMock(label: string, step: Step, mock: unknown, errors: string[]) {
  if (findKind(step.kind) === undefined) return
  const schema = stepKind(step.kind, {
    ...(step.inputs && { inputs: step.inputs }),
    ...(step.outputs && { outputs: step.outputs }),
  }).outputs
  for (const one of violations(schema, mock))
    errors.push(
      "mock for '" + label + "': " + (one.path.join('.') || 'result') + ': ' + one.problem,
    )
}

interface Mocked {
  readonly errors: string[]
  /** The result consumers read: a loop step's last round. */
  readonly results: Record<string, unknown>
  readonly rounds: Record<string, number>
}

function loopMock(id: string, mock: unknown, steps: { step: Step; loop: Step }, into: Mocked) {
  const { step, loop } = steps
  const max = untilMax(loop) ?? 0
  if (!Array.isArray(mock))
    into.errors.push("mock for '" + id + "': a loop step takes an array, one element per round")
  else if (mock.length > max)
    into.errors.push(
      "mock for '" + id + "': " + mock.length + ' rounds, the loop runs at most ' + max,
    )
  else {
    into.rounds[id] = mock.length
    mock.forEach((round, index) => checkMock(id + '[' + index + ']', step, round, into.errors))
    into.results[id] = mock[mock.length - 1]
  }
}

function collectMocks(workflow: Workflow, mocks: Readonly<Record<string, unknown>>): Mocked {
  const steps = addressedSteps(workflow)
  const into: Mocked = { errors: [], results: {}, rounds: {} }
  for (const [id, mock] of Object.entries(mocks)) {
    const step = steps.find(one => one.id === id)
    const loop = workflow.steps.find(one => one.kind === 'loop' && one.id === id.split('/')[0])
    if (step === undefined) into.errors.push("mock for unknown step '" + id + "'")
    else if (step.kind === 'loop')
      into.errors.push("mock for loop '" + id + "': mock its steps as '" + id + "/<step>'")
    else if (loop !== undefined) loopMock(id, mock, { step, loop }, into)
    else if (Array.isArray(mock))
      into.errors.push("mock for '" + id + "': only a loop step takes an array")
    else {
      checkMock(id, step, mock, into.errors)
      into.results[id] = mock
    }
  }
  return into
}

const verdictOf = (value: boolean | undefined) =>
  value === true ? 'run' : value === false ? 'skipped' : 'unknown'

const decide = async (step: Step, state: RunStateFile): Promise<Verdict> =>
  step.group !== undefined && state.steps[step.group]?.state !== 'ok'
    ? { value: false, reason: `include ${step.group} did not run` }
    : step.when === undefined
      ? { value: true, reason: '' }
      : judge(step.when, async node =>
          node.output === undefined
            ? { value: undefined, reason: 'card facts are not simulated' }
            : outputVerdict(node, state),
        )

/**
 * Walks the plan in order with the mocks as results: no agent, script or tracker is reached.
 * ponytail: a loop child's `when` is judged once on the final round, per-round conditions need the engine.
 */
export async function simulate(
  workflow: Workflow,
  mocks: Readonly<Record<string, unknown>>,
): Promise<Simulation> {
  const { errors, results, rounds } = collectMocks(workflow, mocks)
  if (errors.length > 0) return { errors }
  const state = { steps: {} } as unknown as RunStateFile & {
    steps: Record<string, { state: string; outputs?: object }>
  }
  const out: SimulatedStep[] = []
  for (const step of addressedSteps(workflow)) {
    const verdict = await decide(step, state)
    const result = results[step.id]
    state.steps[step.id] = {
      state: verdict.value === true ? 'ok' : verdict.value === false ? 'skipped' : 'pending',
      ...(verdict.value === true && isMap(result) && { outputs: result }),
    }
    out.push({
      id: step.id,
      verdict: verdictOf(verdict.value),
      ...(verdict.value !== true && { reason: verdict.reason }),
      ...(step.id in rounds && { rounds: rounds[step.id] as number }),
    })
  }
  return { steps: out }
}
