import { basename, extname } from 'node:path'
import {
  errorAt,
  nameError,
  KIND_NAMES,
  skillNameSchema,
  STEP_ID,
  type Lines,
  type WorkflowError,
} from '../grammar'
import { parseStrict } from '../grammar/parse'
import { violations, textsOf, type JsonSchema, type Path } from '../schema'
import type { StepKind } from './kind'

/** The keys a kind file accepts. */
const KEYS = ['version', 'name', 'skill', 'inputs', 'outputs', 'description', 'with', 'escalations']
const ESCALATIONS = ['failed', 'blocked', 'needs-decision'] as const
/** The JSON Schema keywords the package's validator understands (`schema.ts`). */
const KEYWORDS = [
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
]
interface KindFile {
  name?: unknown
  skill: string
  description?: string
  inputs?: JsonSchema
  outputs?: JsonSchema
  with?: JsonSchema
  escalations?: Partial<Record<(typeof ESCALATIONS)[number], string>>
  [key: string]: unknown
}
const RESERVED: readonly string[] = [...KIND_NAMES, 'loop']

const kindFileSchema: JsonSchema = {
  type: 'object',
  required: ['version', 'name', 'skill'],
  properties: {
    version: { const: 1 },
    name: { type: 'string', pattern: STEP_ID },
    skill: skillNameSchema,
    description: { type: 'string' },
    inputs: { type: 'object' },
    outputs: { type: 'object' },
    with: { type: 'object' },
    escalations: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(ESCALATIONS.map(status => [status, { type: 'string' }])),
    },
  },
}

/** Every schema keyword outside the package's subset, with its path. */
function foreignKeywords(schema: unknown, path: Path): Path[] {
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) return []
  return Object.entries(schema).flatMap(([key, value]) => {
    const here = [...path, key]
    if (!KEYWORDS.includes(key)) return [here]
    if (key === 'properties' && typeof value === 'object' && value !== null)
      return Object.entries(value).flatMap(([name, child]) =>
        foreignKeywords(child, [...here, name]),
      )
    if (key === 'items' || key === 'additionalProperties') return foreignKeywords(value, here)
    if (key === 'anyOf' && Array.isArray(value))
      return value.flatMap((child, index) => foreignKeywords(child, [...here, index]))
    return []
  })
}

const objectSchema = (schema: unknown): JsonSchema => ({
  type: 'object',
  ...(schema as JsonSchema | undefined),
})

/** Every refusal of a parsed kind file. */
function refusals(
  value: KindFile | null,
  file: string,
  lines: Lines,
  isSafeText: (value: string) => boolean,
): WorkflowError[] {
  const at = (path: Path, problem: string, fix: string) =>
    errorAt({ file, lines }, path, { problem, fix })
  const name = typeof value?.name === 'string' ? value.name : basename(file, extname(file))
  return [
    ...violations(kindFileSchema, value).map(found => errorAt({ file, lines }, found.path, found)),
    ...Object.keys(value ?? {})
      .filter(key => !KEYS.includes(key))
      .map(key => at([key], `unknown key '${key}'`, `use one of ${KEYS.join(', ')}`)),
    ...nameError(value, file, lines),
    ...(RESERVED.includes(name)
      ? [
          at(
            ['name'],
            `'${name}' is the name of a shipped kind or of loop, which a project cannot redefine`,
            'choose another name',
          ),
        ]
      : []),
    ...['inputs', 'outputs', 'with'].flatMap(key =>
      foreignKeywords(value?.[key], [key]).map(path =>
        at(
          path,
          `schema keyword '${String(path.at(-1))}' is outside the supported subset`,
          `use only ${KEYWORDS.join(', ')}`,
        ),
      ),
    ),
    ...textsOf(value ?? {})
      .filter(([, text]) => !isSafeText(text))
      .map(([path]) => at(path, 'text is not safe to send to an agent', 'write plain text')),
  ]
}

/**
 * A project kind: `.pair/adoption/tech/kinds/<name>.yaml` read as an agent `StepKind` (ADR-032: a kind
 * is data). Refused with file, line, key and fix; never loaded unless a workflow cites it.
 */
export function loadProjectKind(
  text: string,
  file: string,
  isSafeText: (value: string) => boolean = () => true,
):
  | { readonly kind: StepKind; readonly errors: readonly [] }
  | { readonly errors: WorkflowError[] } {
  const source = parseStrict(text, file)
  if (source.lines === undefined) return { errors: [...source.errors] }
  const { lines, value } = source as { lines: Lines; value: KindFile | null }
  const errors = refusals(value, file, lines, isSafeText)
  const name = basename(file, extname(file))
  if (errors.length > 0) return { errors }
  const found = value as KindFile
  const escalations = found.escalations ?? {}
  return {
    errors: [],
    kind: {
      name,
      defaultSkill: found.skill,
      defaultInteractive: false,
      defaultContext: 'handoff',
      inputs: objectSchema(found.inputs),
      outputs: objectSchema(found.outputs),
      with: { additionalProperties: false, ...objectSchema(found.with) },
      returns: {
        failed: escalations.failed ?? 'the step could not do its work',
        blocked: escalations.blocked ?? 'a required fact, permission or resource is unavailable',
        'needs-decision':
          escalations['needs-decision'] ?? 'a decision for a person blocks the step',
      },
      ...(found.description !== undefined && { description: found.description }),
    },
  }
}
