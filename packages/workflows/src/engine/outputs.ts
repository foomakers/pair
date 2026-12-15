import { ancestorsOf, type Step, type Workflow } from '../grammar'
import { fieldsOf, type StepResult } from '../kinds'
import type { RunStateFile } from './types'

export function mergeOutputs(
  ...sources: (Readonly<Record<string, unknown>> | undefined)[]
): Record<string, unknown> {
  const merged: Record<string, unknown> = {}
  for (const source of sources) {
    // A report belongs to the review that produced it.
    if (typeof source?.['reviewedHead'] === 'string') delete merged['reportPath']
    Object.assign(merged, source)
  }
  return merged
}

export interface OutputSource {
  readonly id: string
  readonly outputs: Readonly<Record<string, unknown>>
  /** A replayed boundary: ordered after every earlier source. */
  readonly ordered?: boolean
}

/**
 * Outputs of several sources. A later source overrides an earlier one it is ordered after
 * (`needs`). Same-named arrays from sources not ordered against each other are concatenated, each
 * item's `id` prefixed by its source id.
 */
export function mergeSources(
  base: Readonly<Record<string, unknown>>,
  sources: readonly OutputSource[],
  orderedBefore: (earlier: string, later: OutputSource) => boolean,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base }
  const live: Record<string, { id: string; value: readonly unknown[] }[]> = {}
  for (const source of sources) {
    // A report belongs to the review that produced it.
    if (typeof source.outputs['reviewedHead'] === 'string') delete merged['reportPath']
    for (const [key, value] of Object.entries(source.outputs)) {
      if (!Array.isArray(value)) {
        merged[key] = value
        delete live[key]
        continue
      }
      const unordered = (live[key] ?? []).filter(entry => !orderedBefore(entry.id, source))
      const group = [...unordered, { id: source.id, value }]
      live[key] = group
      merged[key] =
        group.length === 1
          ? value
          : group.flatMap(entry =>
              entry.value.map(item =>
                typeof item === 'object' && item !== null && 'id' in item
                  ? { ...item, id: `${entry.id}/${String(item.id)}` }
                  : item,
              ),
            )
    }
  }
  return merged
}

/** Earlier outputs, with fresh replay inputs at the boundary where they take effect. */
export function inputsBefore(
  step: Step,
  steps: readonly Step[],
  state: RunStateFile,
): Record<string, unknown> {
  const ancestors = ancestorsOf(step, steps)
  const sources: OutputSource[] = steps
    .filter(one => ancestors.has(one.id))
    .map(one => ({ id: one.id, outputs: state.steps[one.id]?.outputs ?? {} }))
  const replayAt = steps.findIndex(one => one.id === state.replay?.from)
  const stepAt = steps.findIndex(one => one.id === step.id)
  if (state.replay !== undefined && replayAt >= 0 && replayAt <= stepAt) {
    const at = sources.findIndex(source => steps.findIndex(one => one.id === source.id) >= replayAt)
    const position = at < 0 ? sources.length : at
    sources.splice(position, 0, {
      id: state.replay.from,
      outputs: state.replay.inputs ?? {},
      ordered: true,
    })
  }
  const ancestorsOfSource = (id: string) => {
    const one = steps.find(item => item.id === id)
    return one === undefined ? new Set<string>() : ancestorsOf(one, steps)
  }
  return mergeSources(
    { card: state.card },
    sources,
    (earlier, later) => later.ordered === true || ancestorsOfSource(later.id).has(earlier),
  )
}

export function workflowInputs(state: RunStateFile, workflow: Workflow, step: Step) {
  const inputs = inputsBefore(step, workflow.steps, state)
  return step.kind === 'loop' ? mergeOutputs(inputs, state.latest) : inputs
}

const valueAt = (value: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>(
    (here, key) =>
      typeof here === 'object' && here !== null && Object.hasOwn(here, key)
        ? (here as Record<string, unknown>)[key]
        : undefined,
    value,
  )

/**
 * The values of the inputs a step declares, by their declared name: `<step>.<field>[.<nested>]` reads
 * the outputs stored under that step, a bare name the launch arguments and earlier outputs. An absent
 * value is missing, never a default.
 */
export function declaredInputs(
  step: Step,
  state: RunStateFile,
  produced: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const found = Object.keys(step.inputs?.properties ?? {}).map(name => {
    const [id = '', ...path] = name.split('.')
    return [
      name,
      path.length === 0 ? produced[name] : valueAt(state.steps[id]?.outputs, path),
    ] as const
  })
  return Object.fromEntries(found.filter(([, value]) => value !== undefined))
}

export function resultOutputs(outputs: Parameters<typeof fieldsOf>[0], settled: StepResult) {
  return Object.fromEntries(
    fieldsOf(outputs)
      .filter(name => name in settled)
      .map(name => [name, settled[name]]),
  )
}
