export interface Schedulable {
  readonly id: string
  readonly prerequisites: readonly string[]
}

/** Selected prerequisites of a card that are not completed yet. Outside ones are the host's concern. */
export function blockedBy(
  card: Schedulable,
  selected: ReadonlySet<string>,
  completed: (id: string) => boolean,
): string[] {
  return card.prerequisites.filter(dep => selected.has(dep) && !completed(dep))
}

/** Next cards to start, in the given order: unsettled, unblocked, within the parallel limit. */
export function startable<T extends Schedulable>(
  cards: readonly T[],
  state: {
    settled: (id: string) => boolean
    completed: (id: string) => boolean
    running: number
    limit: number
  },
): T[] {
  const selected = new Set(cards.map(card => card.id))
  return cards
    .filter(card => !state.settled(card.id) && !blockedBy(card, selected, state.completed).length)
    .slice(0, Math.max(0, state.limit - state.running))
}
