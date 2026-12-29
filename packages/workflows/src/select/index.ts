import type { FactoryCriterion, FactorySelection } from '../factory'

/** The card facts a filter reads, at the moment it is evaluated. */
export interface CardFacts {
  readonly labels: readonly string[]
  readonly riskTagFamily?: string | null
  readonly status?: string
  /** The tracker could not read the status. Other card facts remain usable. */
  readonly statusError?: string
  readonly assignee?: string
  readonly assignees?: readonly string[]
}

/** `select.filter` and `when`: AND between keys, any-of inside a list. */
export interface Filter {
  readonly has?: readonly string[]
  readonly lacks?: readonly string[]
  readonly status?: readonly string[]
  readonly assignee?: readonly string[]
}

const owners = (card: Pick<CardFacts, 'assignees' | 'assignee'>) =>
  card.assignees ?? (card.assignee === undefined ? [] : [card.assignee])

/** Whether `card` matches `filter`; a filter with no key matches everything. */
export function matches(filter: Filter, card: CardFacts): boolean {
  const { has, lacks, status, assignee } = filter
  return (
    (has === undefined || has.some(label => card.labels.includes(label))) &&
    (lacks === undefined || !lacks.some(label => card.labels.includes(label))) &&
    (status === undefined || (card.status !== undefined && status.includes(card.status))) &&
    (assignee === undefined || owners(card).some(login => assignee.includes(login)))
  )
}

export const ORDER_KEYS = ['priority', 'number', 'created', 'status'] as const
type OrderKey = (typeof ORDER_KEYS)[number]
const defaultOrder = ['priority', 'number'] as const

export interface CardSelection {
  readonly filter?: Omit<Filter, 'assignee'> & { readonly assignee?: string }
  readonly order?: readonly OrderKey[]
}

function selectionFilter(value: CardSelection['filter'] = {}): Filter {
  const { assignee, ...filter } = value
  return assignee === undefined ? filter : { ...filter, assignee: [assignee] }
}

const statusOverlap = (status?: readonly string[], flags?: readonly string[]) =>
  (status ?? flags)?.some(one => flags === undefined || flags.includes(one)) === true

export function effectiveSelection(
  workflow?: CardSelection,
  configuration?: CardSelection,
  flags: Filter = {},
) {
  const selected = selectionFilter(configuration?.filter ?? workflow?.filter)
  const { status, ...otherSelected } = selected
  const { status: flagStatus, ...otherFlags } = flags
  const statusCanMatch = statusOverlap(status, flagStatus)
  return {
    order: configuration?.order ?? workflow?.order ?? defaultOrder,
    accepts: (card: CardFacts) => matches(selected, card) && matches(flags, card),
    needsStatus: (card: CardFacts) =>
      statusCanMatch && matches(otherSelected, card) && matches(otherFlags, card),
  }
}

export interface OrderableCard {
  readonly id: string
  readonly priority?: number
  readonly created?: string
  readonly status?: string
}

export function orderCards<T extends OrderableCard>(
  cards: readonly T[],
  order: readonly OrderKey[],
): T[] {
  return [...cards].sort((a, b) => {
    for (const key of order) {
      const result =
        key === 'number'
          ? a.id.localeCompare(b.id, 'en', { numeric: true })
          : key === 'priority'
            ? (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER)
            : (a[key] ?? '\uffff').localeCompare(b[key] ?? '\uffff')
      if (result !== 0) return result
    }
    return 0
  })
}

/** Legacy filters use an implicit AND between fields and a scalar assignee. */
function workflowCriterion(filter?: CardSelection['filter']): FactoryCriterion | undefined {
  const { has, lacks, status, assignee } = selectionFilter(filter)
  const clauses = [
    has && { has },
    lacks && { lacks },
    status && { status },
    assignee && { assignee },
  ].filter(clause => clause !== undefined)
  return clauses.length > 1 ? { and: clauses } : clauses[0]
}

export function effectiveFactorySelection(
  selection: FactorySelection,
  workflow?: CardSelection,
): FactorySelection & { readonly order: readonly OrderKey[] } {
  const criteria = selection.criteria ?? workflowCriterion(workflow?.filter)
  return {
    ...selection,
    ...(criteria !== undefined && { criteria }),
    order: selection.order ?? workflow?.order ?? defaultOrder,
  }
}

export interface FactoryCard extends OrderableCard, Omit<CardFacts, 'labels'> {
  readonly labels?: readonly string[]
  readonly closed?: boolean
  readonly cardType?: string
  readonly ancestors?: readonly { readonly id: string; readonly type?: string }[]
  readonly dependenciesClosed?: boolean
  readonly factErrors?: Readonly<Record<string, string>>
  readonly error?: string
}

type FactoryLeaf = Exclude<FactoryCriterion, { and: unknown } | { or: unknown } | { not: unknown }>
type AncestryCriterion = Extract<
  FactoryLeaf,
  { initiative: unknown } | { epic: unknown } | { root: unknown }
>

function leaves(criterion?: FactoryCriterion): FactoryLeaf[] {
  if (criterion === undefined) return []
  if ('and' in criterion) return criterion.and.flatMap(leaves)
  if ('or' in criterion) return criterion.or.flatMap(leaves)
  if ('not' in criterion) return leaves(criterion.not)
  return [criterion]
}

const criterionFacts = {
  status: 'status',
  has: 'labels',
  lacks: 'labels',
  type: 'type',
  initiative: 'ancestors',
  epic: 'ancestors',
  root: 'ancestors',
  assignee: 'assignee',
  risk: 'labels',
  priority: 'priority',
  'closed-dependencies-only': 'dependenciesClosed',
} as const

function factOf(leaf: FactoryLeaf) {
  return criterionFacts[Object.keys(leaf)[0] as keyof typeof criterionFacts]
}

function neededFacts(predicates: readonly FactoryLeaf[], order?: readonly OrderKey[]) {
  const facts = new Set(predicates.map(factOf))
  if (order?.includes('status')) facts.add('status')
  return [...facts]
}

/** Extra facts the tracker must read for the effective selection. */
export function factorySelectionFacts({ criteria, exclusions, order }: FactorySelection) {
  return neededFacts([...leaves(criteria), ...leaves(exclusions)], order).filter(
    fact =>
      fact === 'type' || fact === 'ancestors' || fact === 'dependenciesClosed' || fact === 'status',
  )
}

function unreadableFact(card: FactoryCard, fact: ReturnType<typeof factOf>): string | undefined {
  const error = card.factErrors?.[fact] ?? (fact === 'status' ? card.statusError : undefined)
  if (error !== undefined) return `${fact} unreadable: ${error}`
  const value = fact === 'type' ? card.cardType : fact === 'assignee' ? owners(card) : card[fact]
  return value === undefined ? `${fact} unreadable` : undefined
}

function unreadableAncestor(card: FactoryCard, criterion: FactoryLeaf): string | undefined {
  const gap = card.factErrors?.['initiative']
  if ('initiative' in criterion && gap !== undefined) return `initiative unreadable: ${gap}`
  const ids =
    'initiative' in criterion ? criterion.initiative : 'epic' in criterion ? criterion.epic : []
  const missing = card.ancestors?.find(({ id, type }) => type === undefined && ids.includes(id))
  return missing === undefined ? undefined : `type unreadable for ancestor ${missing.id}`
}

function matchesAncestry(
  criterion: AncestryCriterion,
  { id, ancestors = [] }: FactoryCard,
): boolean {
  if ('initiative' in criterion)
    return ancestors.some(
      ({ id, type }) => type === 'initiative' && criterion.initiative.includes(id),
    )
  if ('epic' in criterion)
    return ancestors.some(({ id, type }) => type === 'epic' && criterion.epic.includes(id))
  return criterion.root.includes(id) || ancestors.some(({ id }) => criterion.root.includes(id))
}

function matchesLeaf(criterion: FactoryLeaf, card: FactoryCard): boolean {
  if ('type' in criterion) return criterion.type.some(type => type === card.cardType)
  if ('priority' in criterion)
    return criterion.priority.some(priority => priority === card.priority)
  if ('initiative' in criterion || 'epic' in criterion || 'root' in criterion)
    return matchesAncestry(criterion, card)
  if ('closed-dependencies-only' in criterion) return card.dependenciesClosed === true
  const facts = { ...card, labels: card.labels ?? [] }
  if ('risk' in criterion)
    return matches({ has: criterion.risk.map(risk => `risk:${risk}`) }, facts)
  return matches(criterion, facts)
}

function evaluate(
  criterion: FactoryCriterion,
  card: FactoryCard,
): { matched: boolean; reason: string } {
  if ('not' in criterion) {
    const { matched, reason } = evaluate(criterion.not, card)
    return { matched: !matched, reason: `not (${reason})` }
  }
  if ('and' in criterion || 'or' in criterion) {
    const all = 'and' in criterion
    const results = (all ? criterion.and : criterion.or).map(child => evaluate(child, card))
    return (
      results.find(result => result.matched !== all) ?? {
        matched: all,
        reason: results.map(result => result.reason).join(all ? ' and ' : ' or '),
      }
    )
  }
  return { matched: matchesLeaf(criterion, card), reason: JSON.stringify(criterion) }
}

function unreadableSelectionFact(
  card: FactoryCard,
  facts: ReturnType<typeof neededFacts>,
  predicates: readonly FactoryLeaf[],
): string | undefined {
  // Check facts even in negated or alternate branches.
  for (const fact of facts) {
    const reason = unreadableFact(card, fact)
    if (reason !== undefined) return reason
  }
  for (const leaf of predicates) {
    const reason = unreadableAncestor(card, leaf)
    if (reason !== undefined) return reason
  }
  return undefined
}

export function selectFactoryCards<T extends FactoryCard>(
  selection: FactorySelection,
  cards: readonly T[],
  workflow?: CardSelection,
): { selected: T[]; excluded: { id: string; reason: string }[] } {
  const { criteria, exclusions, order, maximum } = effectiveFactorySelection(selection, workflow)
  const predicates = [...leaves(criteria), ...leaves(exclusions)]
  const facts = neededFacts(predicates, order)
  const exclusionReason = (card: FactoryCard) => {
    if (card.error !== undefined) return card.error
    if (card.closed === true) return 'card closed'
    const unreadable = unreadableSelectionFact(card, facts, predicates)
    if (unreadable !== undefined) return unreadable
    if (criteria !== undefined) {
      const result = evaluate(criteria, card)
      if (!result.matched) return `criterion failed: ${result.reason}`
    }
    if (exclusions !== undefined) {
      const result = evaluate(exclusions, card)
      if (result.matched) return `matched exclusion: ${result.reason}`
    }
    return undefined
  }
  const excluded: { id: string; reason: string }[] = []
  const eligible = cards.filter(card => {
    const reason = exclusionReason(card)
    if (reason === undefined) return true
    excluded.push({ id: card.id, reason })
    return false
  })
  const ordered = orderCards(eligible, order)
  if (maximum === undefined) return { selected: ordered, excluded }
  for (const { id } of ordered.slice(maximum))
    excluded.push({ id, reason: `over maximum of ${maximum}` })
  return { selected: ordered.slice(0, maximum), excluded }
}
