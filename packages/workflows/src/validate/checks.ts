import { errorAt, escalationAction } from '../grammar'
import { isSafeProse } from '../dispatch'
import { fieldsOf, kindOf } from '../kinds'
import { labelOps, labels, planLabels } from '../kinds/labels'
import { textsOf, violations } from '../schema'
import { skillErrors } from './skills'
import type { Check } from './types'

export const withErrors: Check = (workflow, step, _deps, path) => {
  const disallowedClassify =
    step.kind !== 'review' && step.kind !== 'refine-story' && step.with?.['classify'] !== undefined
  const found = step.kind === 'loop' ? [] : violations(kindOf(step.kind).with, step.with ?? {})
  const errors = found
    .filter(one => !(disallowedClassify && one.path.length === 1 && one.path[0] === 'classify'))
    .map(one => errorAt(workflow, [...path, 'with', ...one.path], one))
  if (disallowedClassify)
    errors.push(
      errorAt(workflow, [...path, 'with', 'classify'], {
        problem: "'classify' is only allowed on review and refine-story steps",
        fix: 'remove it or use a review or refine-story step',
      }),
    )
  return errors
}

/** A classify step declares exactly one source (script, prompt or skill) and the outputs it returns. */
export const classifySourceErrors: Check = (workflow, step, _deps, path) => {
  if (step.kind !== 'classify') return []
  const sources = (['script', 'prompt', 'skill'] as const).filter(key => step[key] !== undefined)
  return [
    ...(sources.length === 1
      ? []
      : [
          errorAt(workflow, path, {
            problem: `classify step '${step.id}' declares ${sources.length === 0 ? 'no source' : `several sources (${sources.join(', ')})`}`,
            fix: 'declare exactly one of script, prompt or skill',
          }),
        ]),
    ...(fieldsOf(step.outputs ?? {}).length > 0
      ? []
      : [
          errorAt(workflow, path, {
            problem: `classify step '${step.id}' declares no outputs`,
            fix: 'add outputs with the fields the step returns',
          }),
        ]),
  ]
}

/** Conflicts among the literal operations of a `labels` step; bound values are checked when it runs. */
export const labelsErrors: Check = (workflow, step, _deps, path) => {
  if (step.kind !== 'labels' || violations(labels.with, step.with ?? {}).length > 0) return []
  const known = Object.keys(step.inputs?.properties ?? {})
  const plan = planLabels([], labelOps(step.with ?? {}, known).ops)
  return 'conflicts' in plan
    ? plan.conflicts.map(problem =>
        errorAt(workflow, [...path, 'with'], {
          problem: `invalid-inputs: ${problem}`,
          fix: 'make add, remove and replace disjoint, each replace value under its prefix',
        }),
      )
    : []
}

export const reservedOutputs: Check = (workflow, step, _deps, path) =>
  step.kind !== 'loop' && fieldsOf(kindOf(step.kind).outputs).includes('status')
    ? [
        errorAt(workflow, path, {
          problem: `kind '${step.kind}' declares the reserved output 'status'`,
          fix: 'rename the kind output',
        }),
      ]
    : []

export const gateErrors: Check = (workflow, step, deps, path) => {
  if (step.kind === 'loop') return []
  const own = step.gates
  const inWith = step.with?.['gates']
  const [gates, at] =
    own !== undefined
      ? [own, [...path, 'gates']]
      : kindOf(step.kind).with.properties?.['gates'] !== undefined && Array.isArray(inWith)
        ? [inWith, [...path, 'with', 'gates']]
        : [undefined, path]
  if (gates === undefined) return []
  const known = deps.gateKeys
  const ok = (entry: string) =>
    (entry.startsWith('command:') && entry.length > 8) ||
    (entry.startsWith('target:') && (deps.gateTargets ?? []).includes(entry.slice(7)))
  return gates.flatMap((key: unknown, index) =>
    typeof key !== 'string' || known.includes(key) || ok(key)
      ? []
      : [
          errorAt(workflow, [...at, index], {
            problem: key.startsWith('target:')
              ? `unknown gate target '${key.slice(7)}'`
              : key === 'command:'
                ? 'an empty gate command'
                : `unknown gate key '${key}'`,
            fix:
              known.length > 0
                ? `use one of ${known.join(', ')}`
                : "give each gate a 'Key' in the Custom Gate Registry of way-of-working.md",
          }),
        ],
  )
}

export const safetyErrors: Check = (workflow, step, deps, path) =>
  [...textsOf(step.with ?? {}, [...path, 'with']), ...textsOf(step.args ?? {}, [...path, 'args'])]
    .filter(([, text]) => !deps.isSafeText(text))
    .map(([path, text]) =>
      errorAt(workflow, path, {
        problem: `${JSON.stringify(text)} is not safe to hand to an agent`,
        fix: 'write short plain text: no backtick, no $(, no line break',
      }),
    )

/** A `gate` runs something: `gates`, `checks` or both. */
export const gateNeedsWork: Check = (workflow, step, _deps, path) =>
  step.kind === 'gate' &&
  step.gates === undefined &&
  step.with?.['gates'] === undefined &&
  step.with?.['checks'] === undefined
    ? [
        errorAt(workflow, path, {
          problem: 'a gate has neither gates nor checks',
          fix: "add 'with.gates' (registry keys) or 'with.checks'",
        }),
      ]
    : []

export const failedEscalationErrors: Check = (workflow, step, _deps, path) => {
  const rule = escalationAction(step.escalate?.failed)
  const shorthand = step['on-failed']
  return rule !== undefined && shorthand !== undefined && rule !== shorthand
    ? [
        errorAt(workflow, [...path, 'escalate', 'failed'], {
          problem: 'escalate.failed conflicts with on-failed',
          fix: 'remove on-failed or make both actions agree',
        }),
      ]
    : []
}

export const AGENT_ONLY = ['timeout-minutes', 'retries', 'context', 'prompt', 'args'] as const

export const hostOptionErrors: Check = (workflow, step, _deps, path) =>
  step.kind !== 'loop' && kindOf(step.kind).host === true
    ? AGENT_ONLY.filter(key => step[key] !== undefined).map(key =>
        errorAt(workflow, [...path, key], {
          problem: `${key} is only allowed on an agent step`,
          fix: `remove '${key}'`,
        }),
      )
    : []

export const promptErrors: Check = (workflow, step, deps, path) => {
  if (step.kind === 'loop' || kindOf(step.kind).host === true) return []
  if (step.prompt?.text === undefined) return []
  return isSafeProse(step.prompt.text, deps.isSafeText)
    ? []
    : [
        errorAt(workflow, [...path, 'prompt'], {
          problem: 'prompt text is not safe to hand to an agent',
          fix: 'write plain text without backticks, $( or control characters',
        }),
      ]
}

export const CHECKS: readonly Check[] = [
  (workflow, step, _deps, path) =>
    step.kind === 'brainstorm' && step.interactive === false
      ? [
          errorAt(workflow, [...path, 'interactive'], {
            problem: 'brainstorm requires an interactive session',
            fix: 'remove interactive: false or set it to true',
          }),
        ]
      : [],
  skillErrors,
  classifySourceErrors,
  withErrors,
  labelsErrors,
  reservedOutputs,
  gateErrors,
  gateNeedsWork,
  hostOptionErrors,
  promptErrors,
  safetyErrors,
  failedEscalationErrors,
]
