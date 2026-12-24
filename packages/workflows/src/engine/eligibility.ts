/** The card facts eligibility depends on; status and labels never count. */
export type TrackedCard = { readonly closed: boolean; readonly assignees: readonly string[] }
export type CardReading = TrackedCard | { readonly error: string }

export type Eligibility =
  | { readonly outcome: 'eligible' }
  | { readonly outcome: 'ineligible'; readonly fact: 'closed' }
  | {
      readonly outcome: 'ineligible'
      readonly fact: 'assignee'
      readonly from: readonly string[]
      readonly to: readonly string[]
    }
  | { readonly outcome: 'unknown'; readonly error: string }

/** Compares the card facts at the start of the run with the facts read now. */
export function eligibility(reference: TrackedCard | undefined, now: CardReading): Eligibility {
  if ('error' in now) return { outcome: 'unknown', error: now.error }
  if (reference === undefined)
    return { outcome: 'unknown', error: 'no card facts from the start of the run' }
  if (now.closed && !reference.closed) return { outcome: 'ineligible', fact: 'closed' }
  const from = reference.assignees
  const to = now.assignees
  const current = new Set(to.map(login => login.toLowerCase()))
  // An added co-assignee is not a change, unless the card had nobody.
  const changed =
    from.length === 0 ? to.length > 0 : from.some(login => !current.has(login.toLowerCase()))
  return changed ? { outcome: 'ineligible', fact: 'assignee', from, to } : { outcome: 'eligible' }
}
