import type { StepKind } from './kind'

export interface LabelOps {
  readonly add?: readonly string[]
  readonly remove?: readonly string[]
  /** Prefix (without the colon) to the labels that replace every label under it. */
  readonly replace?: Readonly<Record<string, readonly string[]>>
}

const strings = { type: 'array', items: { type: 'string' } } as const

export const labels: StepKind = {
  name: 'labels',
  defaultInteractive: false,
  defaultContext: 'handoff',
  host: true,
  inputs: {
    type: 'object',
    required: ['card'],
    properties: {
      card: { type: 'string', description: 'The workflow card.' },
      pr: { type: 'integer', description: 'The PR whose labels change when target is pr.' },
    },
  },
  outputs: {
    type: 'object',
    required: ['added', 'removed'],
    properties: {
      added: { ...strings, description: 'The labels the step added.' },
      removed: { ...strings, description: 'The labels the step removed.' },
    },
  },
  with: {
    type: 'object',
    additionalProperties: false,
    properties: {
      target: {
        type: 'string',
        description: 'Label destination: card (default), pr, or a declared input holding either.',
      },
      add: { ...strings, description: 'Labels to add.' },
      remove: { ...strings, description: 'Labels to remove.' },
      replace: {
        type: 'object',
        additionalProperties: strings,
        description:
          'Prefix to labels: every label starting `<prefix>:` is removed, the listed ones (each starting with it) are added.',
      },
    },
  },
  returns: {},
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const has = (list: readonly string[], label: string) => list.some(one => same(one, label))
const under = (label: string, prefix: string) =>
  label.toLowerCase().startsWith(`${prefix.toLowerCase()}:`)

/**
 * The entries of `with` with each one naming a declared input (`known`) swapped for its bound string.
 * Without `bound` they are dropped (validation); with it, a missing or empty one is reported in `missing`.
 */
export function labelOps(
  options: Readonly<Record<string, unknown>>,
  known: readonly string[],
  bound?: Readonly<Record<string, unknown>>,
): { ops: LabelOps; missing: string[] } {
  const missing: string[] = []
  const list = (value: unknown): string[] =>
    (Array.isArray(value) ? (value as string[]) : []).flatMap(entry => {
      if (!known.includes(entry)) return [entry]
      const value = bound?.[entry]
      if (bound === undefined) return []
      if (typeof value === 'string' && value.trim() !== '') return [value]
      missing.push(entry)
      return []
    })
  const replace = Object.fromEntries(
    Object.entries((options['replace'] ?? {}) as Record<string, unknown>).map(
      ([prefix, values]) => [prefix, list(values)],
    ),
  )
  return { ops: { add: list(options['add']), remove: list(options['remove']), replace }, missing }
}

/** The labels to remove and add to reach `ops` from `current`, or every conflict between the operations. */
export function planLabels(
  current: readonly string[],
  { add = [], remove = [], replace = {} }: LabelOps,
): { add: string[]; remove: string[] } | { conflicts: string[] } {
  const conflicts: string[] = []
  const prefixes = Object.keys(replace)
  add
    .filter(label => has(remove, label))
    .forEach(label => conflicts.push(`'${label}' is in both add and remove`))
  prefixes.forEach((prefix, index) => {
    if (prefixes.findIndex(other => same(other, prefix)) !== index)
      conflicts.push(`prefix '${prefix}' is in two replace entries`)
    for (const value of replace[prefix] ?? [])
      if (!under(value, prefix))
        conflicts.push(`'${value}' in replace is outside its prefix '${prefix}:'`)
    add
      .filter(label => under(label, prefix) && !has(replace[prefix] ?? [], label))
      .forEach(label => conflicts.push(`'${label}' is in both add and replace '${prefix}'`))
    remove
      .filter(label => has(replace[prefix] ?? [], label))
      .forEach(label => conflicts.push(`'${label}' is in both remove and replace '${prefix}'`))
  })
  if (conflicts.length > 0) return { conflicts }
  const wanted = [...add, ...prefixes.flatMap(prefix => replace[prefix] ?? [])]
  const drop = [
    ...remove,
    ...current.filter(
      label => prefixes.some(prefix => under(label, prefix)) && !has(wanted, label),
    ),
  ]
  return {
    remove: [...new Set(drop.filter(label => has(current, label)))],
    add: [...new Set(wanted.filter(label => !has(current, label)))],
  }
}
