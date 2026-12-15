import { errorAt, type Workflow, type WorkflowError } from '../grammar'
import { parseStrict } from '../grammar/parse'
import type { Path } from '../schema'

export const PARAM_TYPES = ['string', 'number', 'boolean'] as const
export type ParamType = (typeof PARAM_TYPES)[number]
export type ParamValue = string | number | boolean
export interface ParamDeclaration {
  readonly type: ParamType
  readonly default?: ParamValue
}
export type ParamDeclarations = Readonly<Record<string, ParamDeclaration>>

/** Where values come from: `cli` strings are coerced to the declared type, `file` values must already match it. */
export interface ParamSources {
  readonly cli?: Readonly<Record<string, string>>
  readonly file?: Readonly<Record<string, unknown>>
}

type Located = Pick<Workflow, 'file' | 'lines'>
/** Where an error about a binding is reported: the param declaration, or the include's `with`. */
export interface BindAt {
  readonly source: Located
  readonly path: Path
}

const NAME = /^[A-Za-z][A-Za-z0-9_-]*$/
const MARKER = /\$\$\{|\$\{params\.([^}]*)\}/g
const WHOLE = /^\$\{params\.([^}]*)\}$/
/** Keys whose value names a step, a kind or the file: static, never computed. */
const STATIC_KEYS = new Set([
  'version',
  'name',
  'kind',
  'needs',
  'alias',
  'until',
  'return',
  'on-resume',
  'outputs',
  'supervisor',
])

/** Keys whose subtree is free-form data: STATIC_KEYS do not apply below them. */
const FREE_KEYS = new Set(['with', 'prompt', 'params'])

const matches = (type: ParamType, value: unknown) =>
  typeof value === type && (type !== 'number' || Number.isFinite(value))

function coerce(type: ParamType, raw: string): ParamValue | undefined {
  if (type === 'string') return raw
  if (type === 'boolean') return raw === 'true' ? true : raw === 'false' ? false : undefined
  const number = Number(raw)
  return raw.trim() !== '' && Number.isFinite(number) ? number : undefined
}

/** The errors of a `params` declaration: file, key and fix for each. */
export function paramDeclarationErrors(raw: unknown, source: Located): WorkflowError[] {
  if (raw === undefined) return []
  const at = (path: Path, problem: string, fix: string) => errorAt(source, path, { problem, fix })
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return [
      at(['params'], 'params must be a map of name to declaration', 'write name: {type: string}'),
    ]
  return Object.entries(raw).flatMap(([name, declaration]) => {
    const path = ['params', name]
    if (!NAME.test(name))
      return [at(path, `param name '${name}' is not valid`, `rename it to match ${NAME.source}`)]
    const { type, default: value, ...rest } = (declaration ?? {}) as Record<string, unknown>
    if (!PARAM_TYPES.includes(type as ParamType))
      return [
        at(
          [...path, 'type'],
          `unknown param type ${JSON.stringify(type) ?? 'missing'}`,
          `use one of ${PARAM_TYPES.join(', ')}`,
        ),
      ]
    const extra = Object.keys(rest)[0]
    if (extra !== undefined)
      return [at([...path, extra], `unknown key '${extra}'`, 'use type and default')]
    return value === undefined || matches(type as ParamType, value)
      ? []
      : [
          at(
            [...path, 'default'],
            `default does not match type ${String(type)}`,
            `write a ${String(type)}`,
          ),
        ]
  })
}
type Fail = (name: string | undefined, problem: string, fix: string) => void

/** One param's value from cli, file or default; `undefined` after reporting. */
function resolveOne(
  name: string,
  { type, default: fallback }: ParamDeclaration,
  sources: ParamSources,
  fail: Fail,
): ParamValue | undefined {
  const cli = sources.cli?.[name]
  const file = sources.file?.[name]
  const wrong = (shown: string) =>
    fail(name, `${shown} is not a ${type}`, `pass a ${type} for ${name}`)
  if (cli !== undefined) {
    const value = coerce(type, cli)
    if (value === undefined) wrong(`'${cli}'`)
    return value
  }
  if (file !== undefined) {
    if (!matches(type, file)) wrong(JSON.stringify(file))
    return matches(type, file) ? (file as ParamValue) : undefined
  }
  if (fallback === undefined)
    fail(name, `missing required param '${name}'`, `pass ${name} or give it a default`)
  return fallback
}

/** Precedence: cli over file over default. Every refusal is positioned by `where`. */
export function resolveParams(
  declared: ParamDeclarations,
  sources: ParamSources,
  where: (name?: string) => BindAt,
): { values: Record<string, ParamValue>; errors: WorkflowError[] } {
  const errors: WorkflowError[] = []
  const fail: Fail = (name, problem, fix) => {
    const { source, path } = where(name)
    errors.push(errorAt(source, path, { problem, fix }))
  }
  const given = new Set([...Object.keys(sources.cli ?? {}), ...Object.keys(sources.file ?? {})])
  for (const name of given)
    if (!Object.hasOwn(declared, name))
      fail(
        name,
        `unknown param '${name}'`,
        `use one of ${Object.keys(declared).join(', ') || '(none declared)'}`,
      )
  const values: Record<string, ParamValue> = {}
  for (const [name, declaration] of Object.entries(declared)) {
    const value = resolveOne(name, declaration, sources, fail)
    if (value !== undefined) values[name] = value
  }
  return { values, errors }
}

const HAS_MARKER = /\$\{params\./

type Walk = (node: unknown, path: Path, fixed: boolean) => unknown

/** A string with its markers replaced; `fixed` positions refuse them. */
function substituteText(
  node: string,
  path: Path,
  fixed: boolean,
  {
    lookup,
    fail,
  }: {
    lookup: (path: Path, name: string) => ParamValue | undefined
    fail: Parameters<typeof refuseMarker>[0]
  },
): unknown {
  if (!node.includes('${')) return node
  if (fixed) {
    if (HAS_MARKER.test(node)) refuseMarker(fail, path, 'step ids, kind, keys and step references')
    return node
  }
  const whole = WHOLE.exec(node)
  if (whole) return lookup(path, whole[1]!) ?? node
  return node.replace(MARKER, (marker, name: string | undefined) =>
    name === undefined ? '${' : String(lookup(path, name) ?? marker),
  )
}

const refuseMarker = (
  fail: (path: Path, problem: string, fix: string) => unknown,
  path: Path,
  where: string,
) => fail(path, `markers are static-only here: ${where}`, 'write the value literally')

/** Substitute `${params.x}` in a parsed workflow before validation; `$${` is a literal `${`. */
export function substituteParams(
  raw: unknown,
  values: Readonly<Record<string, ParamValue>>,
  source: Located,
): { value: unknown; errors: WorkflowError[] } {
  const errors: WorkflowError[] = []
  const fail = (path: Path, problem: string, fix: string) =>
    errors.push(errorAt(source, path, { problem, fix }))
  const lookup = (path: Path, name: string): ParamValue | undefined => {
    if (Object.hasOwn(values, name)) return values[name]
    fail(
      path,
      `marker names undeclared param '${name}'`,
      `declare ${name} under params, or escape it as $$` + '{',
    )
    return undefined
  }
  const walk: Walk = (node, path, fixed) => {
    if (typeof node === 'string') return substituteText(node, path, fixed, { lookup, fail })
    if (Array.isArray(node)) return node.map((item, index) => walk(item, [...path, index], fixed))
    if (typeof node !== 'object' || node === null) return node
    return Object.fromEntries(
      Object.entries(node).map(([key, member]) => {
        if (HAS_MARKER.test(key)) refuseMarker(fail, [...path, key], 'keys and step ids')
        const declaration = path.length === 0 && key === 'params'
        return [
          key,
          declaration
            ? member
            : walk(
                member,
                [...path, key],
                fixed ||
                  (STATIC_KEYS.has(key) && !path.slice(2).some(k => FREE_KEYS.has(String(k)))),
              ),
        ]
      }),
    )
  }
  return { value: walk(raw, [], false), errors }
}

/** `--param name=value` arguments as one record; a malformed or repeated name is refused. */
export function parseParamArgs(args: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const arg of args) {
    const eq = arg.indexOf('=')
    const name = arg.slice(0, eq)
    if (eq < 0 || !NAME.test(name)) throw new Error(`--param expects name=value (received: ${arg})`)
    if (Object.hasOwn(out, name)) throw new Error(`--param ${name} is given twice`)
    out[name] = arg.slice(eq + 1)
  }
  return out
}

/** A `--params-file`: a JSON or YAML map of name to value. */
export function parseParamsFile(
  text: string,
  file: string,
): { values?: Record<string, unknown>; errors: WorkflowError[] } {
  const parsed = parseStrict(text, file)
  const refuse = (problem: string): { errors: WorkflowError[] } => ({
    errors: [{ file, line: 1, key: '', problem, fix: 'write a JSON or YAML map of name to value' }],
  })
  if (parsed.value === undefined) return { errors: [...parsed.errors] }
  const value = parsed.value
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? { values: value as Record<string, unknown>, errors: [] }
    : refuse('params file is not a map')
}
