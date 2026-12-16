/** The `when` grammar: card facts and step outputs combined with all, any and not. */

import type { Path } from '../schema'

export const OPERATORS = ['is', 'gt', 'gte', 'lt', 'lte', 'exists'] as const
export type Operator = (typeof OPERATORS)[number]
export const CARD_FIELDS = ['has', 'lacks', 'status', 'assignee'] as const
const COMBINATORS = ['all', 'any', 'not'] as const

/**
 * One node: `all`/`any`/`not` alone, card keys (AND between keys, any-of inside a list), or
 * `output` with one operator.
 */
export interface When {
  readonly all?: readonly When[]
  readonly any?: readonly When[]
  readonly not?: When
  readonly has?: readonly string[]
  readonly lacks?: readonly string[]
  readonly status?: readonly string[]
  readonly assignee?: readonly string[]
  /** `<step>.<name>[.<nested>]`: the status or a declared output of an earlier step. */
  readonly output?: string
  /** A value or a list of values, any of which matches. */
  readonly is?: unknown
  readonly gt?: number
  readonly gte?: number
  readonly lt?: number
  readonly lte?: number
  readonly exists?: boolean
}

/** `<step>.<name>[.<nested>]` or `<loop>/<step>.<name>`, also after expansion. */
export const OUTPUT_REF =
  '^[a-z][a-z0-9-]*(/[a-z][a-z0-9-]*)*\\.[A-Za-z][A-Za-z0-9]*(\\.[A-Za-z][A-Za-z0-9]*)*$'

export const whenSchema = { type: 'object', minProperties: 1 } as const

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** `when.all[1].not` for the path [all, 1, not] below a `when`. */
export const whenPath = (path: Path): string =>
  path.reduce<string>(
    (text, key) => (typeof key === 'number' ? text + '[' + key + ']' : text + '.' + key),
    'when',
  )

export const operatorOf = (node: When): Operator | undefined =>
  OPERATORS.find(operator => Object.hasOwn(node, operator))

export const cardFilter = (node: When): Pick<When, (typeof CARD_FIELDS)[number]> =>
  Object.fromEntries(
    CARD_FIELDS.filter(key => node[key] !== undefined).map(key => [key, node[key]]),
  )

export const splitRef = (ref: string): { id: string; path: readonly string[] } => {
  const dot = ref.indexOf('.')
  return { id: ref.slice(0, dot), path: ref.slice(dot + 1).split('.') }
}

export interface Leaf {
  readonly node: When
  /** Where the leaf sits below `when`. */
  readonly path: Path
}

/** The predicates of a condition: the nodes holding card keys or an `output`, depth first. */
export function leaves(when: unknown, path: Path = []): Leaf[] {
  if (!isMap(when)) return []
  const node = when as When
  const nested = [
    ...(['all', 'any'] as const).flatMap(key => {
      const list = node[key]
      return Array.isArray(list) ? list.flatMap((item, i) => leaves(item, [...path, key, i])) : []
    }),
    ...(node.not === undefined ? [] : leaves(node.not, [...path, 'not'])),
  ]
  const own = node.output !== undefined || CARD_FIELDS.some(key => node[key] !== undefined)
  return [...(own ? [{ node, path }] : []), ...nested]
}

export const outputRefs = (when: When | undefined): string[] =>
  leaves(when).flatMap(({ node }) => (node.output === undefined ? [] : [node.output]))

/** The labels the card conditions of a `when` name. */
export const labelsOf = (when: When | undefined): string[] =>
  leaves(when).flatMap(({ node }) => [...(node.has ?? []), ...(node.lacks ?? [])])

/** The same condition with every `output` reference rewritten. */
export function mapOutputs(when: When, rewrite: (ref: string) => string): When {
  return {
    ...when,
    ...(when.output !== undefined && { output: rewrite(when.output) }),
    ...(when.all && { all: when.all.map(one => mapOutputs(one, rewrite)) }),
    ...(when.any && { any: when.any.map(one => mapOutputs(one, rewrite)) }),
    ...(when.not && { not: mapOutputs(when.not, rewrite) }),
  }
}

export interface WhenProblem {
  readonly path: Path
  readonly problem: string
  readonly fix: string
}

const FORMS = 'write all, any, not, card keys or output with an operator'
const isIn = (list: readonly string[]) => (key: string) => list.includes(key)
const isCombinator = isIn(COMBINATORS)
const isOperator = isIn(OPERATORS)
const isCard = isIn(CARD_FIELDS)
const scalar = (value: unknown) =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value)

const bad = (path: Path, problem: string, fix: string, at: Path = path): WhenProblem[] => [
  { path: at, problem, fix },
]

function combinatorProblems(when: Record<string, unknown>, key: string, path: Path): WhenProblem[] {
  const other = Object.keys(when).find(one => one !== key)
  if (other !== undefined)
    return bad(
      path,
      "'" + key + "' cannot be combined with '" + other + "'",
      'put each condition in its own entry of an all list',
    )
  const value = when[key]
  if (key === 'not') return shapeProblems(value, [...path, 'not'])
  if (!Array.isArray(value) || value.length === 0)
    return bad(path, "'" + key + "' lists no condition", 'list at least one condition', [
      ...path,
      key,
    ])
  return value.flatMap((item, index) => shapeProblems(item, [...path, key, index]))
}

const OPERAND = {
  exists: [(v: unknown) => typeof v === 'boolean', "'exists' takes true or false"],
  is: [
    (v: unknown) => (Array.isArray(v) ? v.length > 0 && v.every(scalar) : scalar(v)),
    "'is' takes a value or a list of values",
  ],
} as const

function operandProblems(operator: string, value: unknown, path: Path): WhenProblem[] {
  const [valid, problem] = OPERAND[operator as keyof typeof OPERAND] ?? [
    (v: unknown) => typeof v === 'number',
    "'" + operator + "' takes a number",
  ]
  return valid(value) ? [] : bad(path, problem, 'fix the value', [...path, operator])
}

function outputProblems(when: Record<string, unknown>, path: Path): WhenProblem[] {
  const keys = Object.keys(when)
  const operators = keys.filter(isOperator)
  const output = when['output']
  const at = (key: string) => [...path, key]
  if (output === undefined)
    return bad(
      path,
      "'" + operators[0] + "' needs an 'output'",
      "write 'output: <step>.<field>'",
      at(operators[0]!),
    )
  if (keys.some(isCard))
    return bad(
      path,
      "'output' cannot be combined with card keys",
      'put each in its own entry of an all list',
      at('output'),
    )
  if (typeof output !== 'string' || !new RegExp(OUTPUT_REF).test(output))
    return bad(path, 'output must be <step>.<field>', 'write output: <step>.<field>', at('output'))
  if (operators.length !== 1)
    return operators.length === 0
      ? bad(path, 'output has no operator', 'add one of ' + OPERATORS.join(', '), at('output'))
      : bad(
          path,
          'one operator per predicate, found ' + operators.join(', '),
          'keep one operator',
          at(operators[1]!),
        )
  return operandProblems(operators[0]!, when[operators[0]!], path)
}

function cardProblems(when: Record<string, unknown>, path: Path): WhenProblem[] {
  return Object.entries(when).flatMap(([key, list]) =>
    Array.isArray(list) && list.every(item => typeof item === 'string')
      ? []
      : bad(path, "'" + key + "' takes a list of strings", 'write ' + key + ': [name]', [
          ...path,
          key,
        ]),
  )
}

/** Shape errors of a condition at any depth, each at its predicate path. */
export function shapeProblems(when: unknown, path: Path = []): WhenProblem[] {
  if (!isMap(when)) return bad(path, 'a condition is a mapping', FORMS)
  const keys = Object.keys(when)
  const known = [...COMBINATORS, ...CARD_FIELDS, 'output', ...OPERATORS]
  const unknown = keys.find(key => !known.includes(key))
  if (unknown !== undefined)
    return bad(path, "unknown key '" + unknown + "'", 'use one of ' + known.join(', '), [
      ...path,
      unknown,
    ])
  if (keys.length === 0) return bad(path, 'empty condition', FORMS)
  const combinator = keys.find(isCombinator)
  if (combinator !== undefined) return combinatorProblems(when, combinator, path)
  return keys.includes('output') || keys.some(isOperator)
    ? outputProblems(when, path)
    : cardProblems(when, path)
}

/** A verdict: true, false, or undefined when a value is missing. */
export interface Verdict {
  readonly value: boolean | undefined
  readonly reason: string
}

const negate = (inner: Verdict): Verdict =>
  inner.value === undefined
    ? inner
    : { value: !inner.value, reason: inner.value ? 'not (' + inner.reason + ')' : inner.reason }

function combine(kind: 'all' | 'any', verdicts: readonly Verdict[]): Verdict {
  const decisive = kind === 'any'
  const found =
    verdicts.find(one => one.value === decisive) ?? verdicts.find(one => one.value === undefined)
  return found ?? { value: !decisive, reason: verdicts.map(one => one.reason).join('; ') }
}

/** A judged condition: the verdict of each node, so a decision can show every leaf. */
export interface Trace {
  readonly verdict: Verdict
  readonly node: When
  readonly op?: 'all' | 'any' | 'not'
  readonly items?: readonly Trace[]
}

/** Kleene logic over the leaves: a missing value is unknown, and the negation of unknown stays unknown. */
export async function judgeTrace(
  when: When,
  leaf: (node: When) => Promise<Verdict>,
): Promise<Trace> {
  if (when.not !== undefined) {
    const inner = await judgeTrace(when.not, leaf)
    return { verdict: negate(inner.verdict), node: when, op: 'not', items: [inner] }
  }
  const kind = when.all ? 'all' : when.any ? 'any' : undefined
  if (kind === undefined) return { verdict: await leaf(when), node: when }
  const items: Trace[] = []
  for (const one of when[kind] ?? []) items.push(await judgeTrace(one, leaf))
  return {
    verdict: combine(
      kind,
      items.map(one => one.verdict),
    ),
    node: when,
    op: kind,
    items,
  }
}

export const judge = async (when: When, leaf: (node: When) => Promise<Verdict>) =>
  (await judgeTrace(when, leaf)).verdict
