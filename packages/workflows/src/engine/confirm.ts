import type { KindName } from '../grammar'
import type { StepResult } from '../kinds'
import { matches } from '../select'

export interface ResultFacts {
  readonly classify?: boolean
  readonly riskFloor?: string | undefined
  readonly root?: string
  readonly cards?: readonly { readonly id: string; readonly ancestors: readonly string[] }[]
  readonly head?: string
  /** The adopted label family. An omitted family uses the default; null disables risk tags. */
  readonly riskTagFamily?: string | null
  readonly pr?: { readonly labels: readonly string[] }
  readonly card?: {
    readonly boardStatus: string | null
    readonly labels: readonly string[]
    readonly body: string
  }
}

export const hasResultFacts = (kind: KindName): boolean =>
  kind === 'implement' ||
  kind === 'refine-story' ||
  kind === 'plan-tasks' ||
  kind === 'classify' ||
  kind === 'brainstorm'

export const unconfirmed = (detail: string): StepResult => ({
  status: 'failed',
  reason: 'result-not-confirmed',
  summary: 'The workflow host could not confirm the step result.',
  detail,
})

export function confirmResult(
  kind: KindName,
  result: StepResult,
  facts: ResultFacts,
  prTarget = false,
): StepResult {
  if (result.status !== 'ok' || !hasResultFacts(kind)) return result
  if (kind === 'classify') return confirmClassification(result, facts, prTarget)
  if (kind === 'implement') return confirmHead(result, facts.head)
  if (kind === 'brainstorm') return confirmCards(result, facts)
  return confirmCardKind(kind, result, facts)
}

function confirmCardKind(kind: KindName, result: StepResult, facts: ResultFacts): StepResult {
  const card = facts.card
  if (card === undefined || card.boardStatus !== result['boardStatus'])
    return mismatch('boardStatus', result['boardStatus'], card?.boardStatus)
  const body = cleanBody(card.body)
  return kind === 'refine-story'
    ? confirmRefinement(result, card, body, facts)
    : confirmTasks(result, body)
}

function confirmCards(result: StepResult, facts: ResultFacts): StepResult {
  const cards = result['cards']
  const root = facts.root
  if (!Array.isArray(cards) || root === undefined) return mismatch('cards', cards, facts.cards)
  const missing = cards.find(
    id => !facts.cards?.some(card => card.id === id && card.ancestors.includes(root)),
  )
  return missing === undefined ? result : mismatch('card under root', missing, facts.cards)
}

function mismatch(field: string, expected: unknown, actual: unknown): StepResult {
  return unconfirmed(
    `${field}: declared ${JSON.stringify(expected)}, observed ${JSON.stringify(actual) ?? 'unavailable'}`,
  )
}

const cleanBody = (body: string) =>
  body.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[^\n]*$/gm, '').replace(/<!--[\s\S]*?-->/g, '')

const RISK_TIERS = ['green', 'yellow', 'red']

function confirmHead(result: StepResult, head: string | undefined): StepResult {
  return head !== undefined && head === result['head']
    ? result
    : mismatch('PR head', result['head'], head)
}

const belowRiskFloor = (tier: unknown, floor: string | undefined) =>
  RISK_TIERS.indexOf(String(tier)) < RISK_TIERS.indexOf(floor ?? '')

function confirmClassification(
  result: StepResult,
  facts: ResultFacts,
  prTarget: boolean,
): StepResult {
  const floor = prTarget ? facts.riskFloor : undefined
  if (belowRiskFloor(result['tier'], floor)) return mismatch('risk floor', floor, result['tier'])
  const labels = (prTarget ? facts.pr : facts.card)?.labels
  const family = facts.riskTagFamily === undefined ? 'risk' : facts.riskTagFamily
  const observed =
    family === null ? [] : (labels ?? []).filter(label => label.startsWith(`${family}:`))
  return observed.length === 1 && observed[0] === `${family}:${result['tier']}`
    ? result
    : mismatch('riskTag', `${family}:${result['tier']}`, labels)
}

function confirmRefinement(
  result: StepResult,
  card: NonNullable<ResultFacts['card']>,
  body: string,
  facts: ResultFacts,
): StepResult {
  const family = facts.riskTagFamily === undefined ? 'risk' : facts.riskTagFamily
  const risk = result['riskTag']
  const observed =
    family === null
      ? []
      : RISK_TIERS.map(tier => `${family}:${tier}`).filter(tag => matches({ has: [tag] }, card))
  if (facts.classify !== false && (observed.length !== 1 || risk !== observed[0]))
    return mismatch('riskTag', risk, card.labels)
  const required = ['Acceptance Criteria', 'Technical Analysis', 'Assumptions']
  const missing = required.find(
    section => !body.split('\n').some(line => line.trimEnd() === `## ${section}`),
  )
  if (missing) return mismatch(missing, 'present', 'missing')
  return result
}

function confirmTasks(result: StepResult, body: string): StepResult {
  const taskSection = /^## Task Breakdown[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body)?.[1]
  if (taskSection === undefined) return mismatch('Task Breakdown', 'present', 'missing')
  const tasks = new Set(
    [...taskSection.matchAll(/^\s*- \[[ xX]\]\s+\*\*(T-\d+)\*\*:/gm)].map(match => match[1]),
  )
  return tasks.size === result['tasks'] ? result : mismatch('tasks', result['tasks'], tasks.size)
}
