import { splitRef, type Trace, type When } from '../grammar/when'
import { readState } from './store'
import type { RunDirectory } from './types'

/** The text limit of a recorded string. */
const MAX_TEXT = 80

export type Outcome = 'true' | 'false' | 'unknown'
export type Scalar = string | number | boolean

/** One predicate of a decision: compact, declared scalars only. */
export interface DecisionNode {
  readonly result: Outcome
  readonly op?: 'all' | 'any' | 'not'
  readonly items?: readonly DecisionNode[]
  /** A card leaf: the declared card keys and their values. */
  readonly card?: Readonly<Record<string, readonly string[]>>
  /** An output leaf: the producer, the output field and the value seen, or why it is missing. */
  readonly output?: {
    readonly producer: string
    readonly field: string
    readonly value?: Scalar
    readonly missing?: string
  }
}

/** Why a step ran or was passed over, as the engine decided it. */
export interface WhenDecision {
  readonly id: string
  readonly round?: number
  readonly attempt: number
  readonly outcome: Outcome
  readonly tree: DecisionNode
}

/** A string over the limit ends in an ellipsis marker; nothing but a scalar is ever recorded. */
export const clip = (value: unknown): Scalar | undefined => {
  if (typeof value === 'string')
    return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) + '…' : value
  return typeof value === 'number' || typeof value === 'boolean' ? value : undefined
}

export const outcomeOf = (value: boolean | undefined): Outcome =>
  value === undefined ? 'unknown' : value ? 'true' : 'false'

/** The fact an output leaf saw: a value, or the reason it is missing. */
export function outputFact(ref: string, found: { present: boolean; value: unknown }, why: string) {
  const { id, path } = splitRef(ref)
  const field = path.join('.')
  const value = clip(found.value)
  return found.present && value !== undefined
    ? { producer: id, field, value }
    : { producer: id, field, missing: found.present ? 'not a scalar' : why }
}

type Facts = Map<When, Pick<DecisionNode, 'card' | 'output'>>

export const cardFact = (filter: Record<string, readonly string[] | undefined>) =>
  Object.fromEntries(
    Object.entries(filter).map(([key, list]) => [key, (list ?? []).map(one => String(clip(one)))]),
  )

/** The decision tree of a judged condition; leaf facts come from the evaluation itself. */
export function decisionTree(trace: Trace, facts: Facts): DecisionNode {
  const result = outcomeOf(trace.verdict.value)
  if (trace.op === undefined) return { result, ...facts.get(trace.node) }
  return { result, op: trace.op, items: (trace.items ?? []).map(one => decisionTree(one, facts)) }
}

const leafText = (node: DecisionNode): string => {
  if (node.output !== undefined) {
    const { producer, field, value, missing } = node.output
    return `${producer}.${field} ${missing === undefined ? '= ' + JSON.stringify(value) : 'missing (' + missing + ')'}`
  }
  return 'card ' + JSON.stringify(node.card ?? {})
}

const treeText = (node: DecisionNode): string =>
  node.op === undefined
    ? `${leafText(node)} -> ${node.result}`
    : `${node.op}(${(node.items ?? []).map(treeText).join(', ')}) -> ${node.result}`

/** The one line monitor and report both show for a decision. */
export const formatDecision = (decision: WhenDecision): string => {
  const place = [
    decision.round === undefined ? '' : ` round ${decision.round}`,
    ` attempt ${decision.attempt}`,
  ]
  return `${decision.id}${place.join('')}: when ${decision.outcome} [${treeText(decision.tree)}]`
}

/** What a skipped step reports: the deciding condition and its outcome. */
export const skipReason = (decision: WhenDecision): string =>
  `skipped: when ${decision.outcome} [${treeText(decision.tree)}]`

export const decisionOf = (
  run: RunDirectory,
  id: string,
  round: number | undefined,
  attempt: number,
) => decisionFor(readState(run)?.decisions, id, round, attempt)

export const decisionFor = (
  decisions: Readonly<Record<string, readonly WhenDecision[]>> | undefined,
  id: string,
  round: number | undefined,
  attempt: number,
) => decisions?.[id]?.find(one => one.round === round && one.attempt === attempt)
