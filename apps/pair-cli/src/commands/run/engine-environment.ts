import type { FileSystemService } from '@pair/content-ops'
import { join } from 'path'

/** What the project declares on top of the default deny list: names or `*` patterns, never values. */
export interface EngineEnvironmentRule {
  readonly allow: readonly string[]
  readonly deny: readonly string[]
}

const DEFAULT_EXCEPTIONS = ['GH_TOKEN', 'GITHUB_TOKEN']

const DEFAULT_DENY = [
  '*_TOKEN',
  '*_SECRET',
  '*_KEY',
  '*_PASSWORD',
  'AWS_ACCESS_KEY_ID',
  'AWS_CONTAINER_CREDENTIALS_FULL_URI',
  'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
  'AWS_WEB_IDENTITY_TOKEN_FILE',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_APPLICATION_CREDENTIALS_JSON',
  'GOOGLE_CREDENTIALS',
  'CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE',
  'AZURE_CREDENTIALS',
  'AZURE_STORAGE_CONNECTION_STRING',
  'AZURE_FEDERATED_TOKEN_FILE',
]

function entries(value: unknown): string[] | undefined {
  if (value === undefined) return []
  const valid =
    Array.isArray(value) &&
    value.every(entry => typeof entry === 'string' && /^[A-Za-z0-9_*]+$/.test(entry))
  return valid ? (value as string[]).map(entry => entry.toUpperCase()) : undefined
}

function readJson(fs: FileSystemService, file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file))
  } catch {
    throw new Error(`${file}: cannot read as JSON`)
  }
}

function parseDeclaration(config: unknown, file: string) {
  const refuse = (reason: string): never => {
    throw new Error(`${file}: ${reason}`)
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config))
    return refuse('expected an object')
  const { enabled, allow, deny, ...rest } = config as Record<string, unknown>
  if (Object.keys(rest).length > 0) refuse('only enabled, allow and deny are supported')
  if (typeof enabled !== 'boolean') refuse('enabled must be true or false')
  const allowed = entries(allow)
  const denied = entries(deny)
  if (!allowed || !denied) return refuse('allow and deny must list variable names or * patterns')
  if (allowed.some(entry => denied.includes(entry)))
    refuse('the same entry is both allowed and denied')
  return { enabled, rule: { allow: allowed, deny: denied } }
}

/** `undefined`: no file, or the protection is declared off. Errors never quote the file. */
export function loadEngineEnvironment(
  fs: FileSystemService,
  main: string,
): EngineEnvironmentRule | undefined {
  const file = join(main, '.pair/adoption/tech/engine-environment.json')
  if (!fs.existsSync(file)) return undefined
  const { enabled, rule } = parseDeclaration(readJson(fs, file), file)
  return enabled ? rule : undefined
}

const isPattern = (entry: string) => entry.includes('*')
const matches = (name: string, pattern: string) =>
  new RegExp(`^${pattern.replaceAll('*', '.*')}$`).test(name)

function isRemoved(name: string, { allow, deny }: EngineEnvironmentRule): boolean {
  if (allow.includes(name)) return false
  if (deny.includes(name)) return true
  if (allow.filter(isPattern).some(pattern => matches(name, pattern))) return false
  if (deny.filter(isPattern).some(pattern => matches(name, pattern))) return true
  if (DEFAULT_EXCEPTIONS.includes(name)) return false
  return DEFAULT_DENY.some(pattern => matches(name, pattern))
}

/** The names the engine must not receive, sorted; `required` ones always pass. */
export function removedVariables(
  names: readonly string[],
  rule: EngineEnvironmentRule,
  required: readonly string[] = [],
): string[] {
  const kept = new Set(required.map(name => name.toUpperCase()))
  return names
    .filter(name => !kept.has(name.toUpperCase()) && isRemoved(name.toUpperCase(), rule))
    .sort()
}

/** The one startup line: every removed name, marked with the engines when another one keeps it. */
export function environmentSummary(
  names: readonly string[],
  rule: EngineEnvironmentRule,
  engines: readonly { readonly id: string; readonly requiredEnv: readonly string[] }[],
): string {
  const removedFrom = new Map<string, string[]>()
  for (const { id, requiredEnv } of engines)
    for (const name of removedVariables(names, rule, requiredEnv))
      removedFrom.set(name, [...(removedFrom.get(name) ?? []), id])
  const listed = [...removedFrom.keys()].sort().map(name => {
    const from = removedFrom.get(name)!
    return from.length === engines.length ? name : `${name} (${from.join(', ')})`
  })
  const what = listed.length > 0 ? `removed ${listed.join(', ')}` : 'protection on, nothing removed'
  return `  Engine environment: ${what}`
}

/** Recovery for a failed step: the removed names its output mentions, else all of them. */
export function recoveryHint(
  step: string,
  engine: string,
  removed: readonly string[],
  output: readonly string[],
): string | undefined {
  if (removed.length === 0) return undefined
  const words = new Set(output.join(' ').split(/[^A-Za-z0-9_]+/))
  const mentioned = removed.filter(name => words.has(name))
  const names = (mentioned.length > 0 ? mentioned : removed).join(', ')
  return `  Step ${step} (${engine}) ran without ${names}. If it needs one, add the name to "allow" in .pair/adoption/tech/engine-environment.json`
}
