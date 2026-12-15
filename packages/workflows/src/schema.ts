/**
 * The subset of JSON Schema the package needs, and its one validator: the grammar, a kind's `with`
 * options and a step's result are all checked here.
 * This subset supports alternatives with `anyOf`, without references or formats.
 */
export interface JsonSchema {
  readonly type?: 'object' | 'array' | 'string' | 'integer' | 'boolean'
  readonly description?: string
  readonly const?: unknown
  readonly enum?: readonly unknown[]
  readonly anyOf?: readonly [JsonSchema, ...JsonSchema[]]
  readonly pattern?: string
  readonly required?: readonly string[]
  readonly properties?: Readonly<Record<string, JsonSchema>>
  readonly additionalProperties?: boolean | JsonSchema
  readonly propertyNames?: { readonly pattern: string }
  readonly minProperties?: number
  readonly minimum?: number
  readonly maximum?: number
  readonly items?: JsonSchema
}

export type Path = readonly (string | number)[]

/** The keywords and types of the subset: what a workflow may declare for the data of a step. */
export const SCHEMA_KEYWORDS = [
  'type',
  'description',
  'const',
  'enum',
  'anyOf',
  'pattern',
  'required',
  'properties',
  'additionalProperties',
  'propertyNames',
  'minProperties',
  'minimum',
  'maximum',
  'items',
] as const
export const SCHEMA_TYPES = ['object', 'array', 'string', 'integer', 'boolean'] as const

/** One way `value` departs from a schema: where, what was found against what was expected, and the remedy. */
export interface Violation {
  readonly path: Path
  readonly problem: string
  readonly fix: string
}

const show = (value: unknown): string => JSON.stringify(value) ?? String(value)

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return Number.isInteger(value) ? 'integer' : typeof value
}

type Scalar = (schema: JsonSchema, value: unknown) => { problem: string; fix: string } | undefined

const SCALAR_CHECKS: readonly Scalar[] = [
  (schema, value) =>
    schema.type !== undefined && typeOf(value) !== schema.type
      ? {
          problem: `expected ${schema.type}, found ${value === null ? 'null' : `${typeOf(value)} ${show(value)}`}`,
          fix: `write a value of type ${schema.type}`,
        }
      : undefined,
  (schema, value) =>
    'const' in schema && value !== schema.const
      ? { problem: `unknown value ${show(value)}`, fix: `use ${show(schema.const)}` }
      : undefined,
  (schema, value) =>
    schema.enum !== undefined && !schema.enum.includes(value)
      ? {
          problem: `unknown value ${show(value)}`,
          fix: `use one of ${schema.enum.map(show).join(', ')}`,
        }
      : undefined,
  (schema, value) =>
    schema.pattern !== undefined && !new RegExp(schema.pattern).test(String(value))
      ? {
          problem: `${show(value)} does not match ${schema.pattern}`,
          fix: `write a value matching ${schema.pattern}`,
        }
      : undefined,
  (schema, value) =>
    schema.minimum !== undefined && typeof value === 'number' && value < schema.minimum
      ? {
          problem: `${show(value)} is below ${schema.minimum}`,
          fix: `use at least ${schema.minimum}`,
        }
      : undefined,
  (schema, value) =>
    schema.maximum !== undefined && typeof value === 'number' && value > schema.maximum
      ? {
          problem: `${show(value)} is above ${schema.maximum}`,
          fix: `use at most ${schema.maximum}`,
        }
      : undefined,
]

function scalarViolations(schema: JsonSchema, value: unknown, path: Path): Violation[] {
  for (const check of SCALAR_CHECKS) {
    const found = check(schema, value)
    if (found) return [{ path, ...found }]
  }
  return []
}

function alternativeViolations(
  alternatives: NonNullable<JsonSchema['anyOf']>,
  value: unknown,
  path: Path,
): Violation[] {
  const errors = alternatives.map(alternative => violations(alternative, value, path))
  if (errors.some(found => found.length === 0)) return []
  const matchingType = alternatives.findIndex(alternative => alternative.type === typeOf(value))
  return errors[matchingType] ?? errors[0] ?? []
}

function keyViolations(schema: JsonSchema, key: string, path: Path): Violation[] {
  const names = schema.propertyNames?.pattern
  if (names !== undefined && !new RegExp(names).test(key))
    return [
      {
        path: [...path, key],
        problem: `key '${key}' does not match ${names}`,
        fix: `rename it to match ${names}`,
      },
    ]
  if (schema.additionalProperties !== false) return []
  const allowed = Object.keys(schema.properties ?? {})
  return [
    {
      path: [...path, key],
      problem: `unknown key '${key}'`,
      fix: allowed.length > 0 ? `use one of ${allowed.join(', ')}` : 'remove it',
    },
  ]
}

function objectViolations(
  schema: JsonSchema,
  value: Readonly<Record<string, unknown>>,
  path: Path,
): Violation[] {
  const keys = Object.keys(value)
  const missing = (schema.required ?? [])
    .filter(key => !(key in value))
    .map(key => ({ path, problem: `missing key '${key}'`, fix: `add '${key}'` }))
  const empty =
    keys.length < (schema.minProperties ?? 0)
      ? [{ path, problem: 'is empty', fix: 'add at least one entry' }]
      : []
  const members = keys.flatMap(key => {
    // Own lookup: `constructor`, `toString`, `__proto__` are keys like any other, never the inherited members.
    const declared = Object.hasOwn(schema.properties ?? {}, key)
      ? schema.properties?.[key]
      : undefined
    if (declared !== undefined) return violations(declared, value[key], [...path, key])
    const named = keyViolations(schema, key, path)
    if (named.length > 0 || typeof schema.additionalProperties !== 'object') return named
    return violations(schema.additionalProperties, value[key], [...path, key])
  })
  return [...missing, ...empty, ...members]
}

/** Every violation of `schema` by `value`, in document order; empty when it conforms. */
export function violations(schema: JsonSchema, value: unknown, path: Path = []): Violation[] {
  const scalar = scalarViolations(schema, value, path)
  if (scalar.length > 0) return scalar
  if (schema.anyOf !== undefined) {
    const alternatives = alternativeViolations(schema.anyOf, value, path)
    if (alternatives.length > 0) return alternatives
  }
  if (Array.isArray(value))
    return value.flatMap((item, index) => violations(schema.items ?? {}, item, [...path, index]))
  if (typeof value === 'object' && value !== null)
    return objectViolations(schema, value as Record<string, unknown>, path)
  return []
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The type a schema declares: `type`, else the one of its `enum` values. */
export const declaredType = (schema: JsonSchema): string | undefined =>
  schema.type ?? (schema.enum?.[0] === undefined ? undefined : typeOf(schema.enum[0]))

const SCALARS = ['string', 'integer', 'boolean']

/** The keyword, type and `enum` violations of one schema, nested schemas apart. */
function ownSubsetViolations(schema: Record<string, unknown>, path: Path): Violation[] {
  const at = (key: string) => [...path, key]
  const keywords = Object.keys(schema)
    .filter(key => !(SCHEMA_KEYWORDS as readonly string[]).includes(key))
    .map(key => ({
      path: at(key),
      problem: `keyword '${key}' is not supported`,
      fix: `use one of ${SCHEMA_KEYWORDS.join(', ')}`,
    }))
  const type = schema['type']
  const badType =
    type !== undefined && !(SCHEMA_TYPES as readonly unknown[]).includes(type)
      ? [
          {
            path: at('type'),
            problem: `type ${show(type)} is not supported`,
            fix: `use one of ${SCHEMA_TYPES.join(', ')}`,
          },
        ]
      : []
  const values = schema['enum']
  const kinds = Array.isArray(values) ? new Set(values.map(typeOf)) : new Set<string>()
  const badList =
    Array.isArray(values) &&
    (values.length === 0 || kinds.size > 1 || ![...kinds].every(one => SCALARS.includes(one)))
      ? [
          {
            path: at('enum'),
            problem:
              values.length === 0 ? 'enum is empty' : 'enum mixes types or holds a non-scalar',
            fix: 'list at least one string, integer or boolean, all of one type',
          },
        ]
      : []
  return [...keywords, ...badType, ...badList]
}

/** Every way a declared schema leaves the subset: unknown keyword or type, empty or mixed `enum`. */
export function subsetViolations(schema: unknown, path: Path = []): Violation[] {
  if (!isMap(schema))
    return [{ path, problem: 'a schema must be a map', fix: 'write a JSON Schema object' }]
  const members = isMap(schema['properties']) ? Object.entries(schema['properties']) : []
  const alternatives = Array.isArray(schema['anyOf']) ? (schema['anyOf'] as unknown[]) : []
  const nested: [unknown, Path][] = [
    ...members.map(([key, one]): [unknown, Path] => [one, [...path, 'properties', key]]),
    ...alternatives.map((one, index): [unknown, Path] => [one, [...path, 'anyOf', index]]),
    ...(['items', 'additionalProperties'] as const)
      .filter(key => schema[key] !== undefined && (key === 'items' || isMap(schema[key])))
      .map((key): [unknown, Path] => [schema[key], [...path, key]]),
  ]
  return [
    ...ownSubsetViolations(schema, path),
    ...nested.flatMap(([one, at]) => subsetViolations(one, at)),
  ]
}

/**
 * The schema at `path` through the declared `properties` of `schema` (optional fields included), or
 * why it cannot be reached: the one resolver of every reference to a step's data.
 */
export function schemaAt(
  schema: JsonSchema,
  path: readonly string[],
): JsonSchema | { readonly problem: string; readonly fix: string } {
  let current = schema
  for (const [index, key] of path.entries()) {
    const here = path.slice(0, index).join('.')
    if (current.properties === undefined)
      return {
        problem: `'${here}' is not an object, it has no field '${key}'`,
        fix: `stop the path at '${here}'`,
      }
    const next = Object.hasOwn(current.properties, key) ? current.properties[key] : undefined
    if (next === undefined)
      return {
        problem: `no field '${key}'${here === '' ? '' : ` in '${here}'`}`,
        fix: `use one of ${Object.keys(current.properties).join(', ') || '(none declared)'}`,
      }
    current = next
  }
  return current
}

/** Every string inside a JSON value, keys of maps included, each with its path: what a safety check reads. */
export function textsOf(value: unknown, path: Path = []): [Path, string][] {
  if (typeof value === 'string') return [[path, value]]
  if (Array.isArray(value)) return value.flatMap((item, index) => textsOf(item, [...path, index]))
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, member]) => [
    [[...path, key], key] as [Path, string],
    ...textsOf(member, [...path, key]),
  ])
}
