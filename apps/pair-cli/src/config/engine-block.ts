/**
 * The optional `engine` block of `pair.config.json` (US-451 T-3).
 *
 * ```json
 * { "engine": { "id": "pi" } }
 * ```
 *
 * DELTA-ONLY (D21): the block exists purely to DEVIATE from the schema default, so a
 * repository with no `pair.config.json` at all resolves an engine and runs (AC12), and
 * `pair-cli install` keeps writing nothing — nothing needs to be written for the default to
 * apply. Its absence is a valid state and never a warning.
 *
 * The known engine ids are INJECTED rather than imported: the config layer is below the
 * command layer (`#registry` and `#config` are imported BY commands, never the reverse), and
 * the engine map is command-layer data. Passing the ids in keeps this guard engine-agnostic —
 * the same reason the automation-policy label is never hardcoded in a skill (D18).
 *
 * Recorded, with the alternatives, in ADL
 * `.pair/adoption/decision-log/2026-08-24-config-schema-guards-take-their-vocabulary-injected.md`
 * — including why this guard is NOT one of `loader.ts`'s `FIELD_GUARDS` (those are the allowlist
 * for what a remote source KB may declare, a different trust boundary).
 */

/** The project-wide engine settings. */
export interface EngineDeclaration {
  id: string
  rateLimitWaitCapMinutes?: number
}

const DECLARABLE_FIELDS = [
  'id',
  'bin',
  'model',
  'idleTimeout',
  'backoff',
  'rateLimitWaitCapMinutes',
] as const
const BACKOFF_FIELDS = ['base', 'factor', 'cap', 'jitter'] as const

export interface EngineBlockOutcome {
  /** The declared engine id, present only when the block is valid. */
  engine?: string
  /**
   * `engine.bin`: where THIS machine keeps the executable, when it is not resolvable on its own.
   *
   * A map keyed by engine id, so one config can pin several. It is the LAST word on resolution and
   * the FIRST thing consulted — a machine that had to declare a path is a machine where guessing
   * has already failed once.
   */
  bin?: Readonly<Record<string, string>>
  /**
   * `engine.model`: the model each engine drives, keyed by engine id.
   *
   * Run-wide, the analogue of `engine.id` — one engine, one model, every stage. PER-STAGE
   * selection is #488's and is deliberately not this.
   */
  model?: Readonly<Record<string, string>>
  /** US-573: `engine.idleTimeout` — seconds without an engine event before `pair run` stops an iteration. */
  idleTimeout?: number
  /** Longest host quota pause in whole minutes. Zero parks immediately. */
  rateLimitWaitCapMinutes?: number
  /** #918: `engine.backoff` — `base` and `cap` in seconds, `factor`, `jitter` (0..1). */
  backoff?: Partial<Record<(typeof BACKOFF_FIELDS)[number], number>>
  /** Validation errors, in the same style as the registry ones (empty ⇒ valid or absent). */
  errors: string[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The largest timeout in whole seconds `setTimeout` can hold (its delay is a signed 32-bit ms count; above it fires at once). */
export const MAX_TIMEOUT_SECONDS = 2147483

/** US-573: `engine.idleTimeout` — absent, or a positive integer of seconds up to `MAX_TIMEOUT_SECONDS`. */
function readIdleTimeout(raw: unknown): { value: { idleTimeout?: number } } | { errors: string[] } {
  if (raw === undefined) return { value: {} }
  if (!Number.isInteger(raw) || Number(raw) <= 0)
    return { errors: ['engine.idleTimeout: must be a positive integer of seconds'] }
  if (Number(raw) > MAX_TIMEOUT_SECONDS)
    return {
      errors: [
        `engine.idleTimeout: must be at most ${MAX_TIMEOUT_SECONDS} seconds (received: ${String(raw)})`,
      ],
    }
  return { value: { idleTimeout: Number(raw) } }
}

const BACKOFF_RANGES = {
  base: [0, MAX_TIMEOUT_SECONDS, 'seconds, 0 or more'],
  factor: [1, Number.MAX_SAFE_INTEGER, 'a number, 1 or more'],
  cap: [0, MAX_TIMEOUT_SECONDS, 'seconds, 0 or more'],
  jitter: [0, 1, 'a number between 0 and 1'],
} as const

function readBackoff(
  raw: unknown,
): { value: Pick<EngineBlockOutcome, 'backoff'> } | { errors: string[] } {
  if (raw === undefined) return { value: {} }
  if (!isPlainObject(raw)) return { errors: ['engine.backoff: must be an object'] }
  for (const [key, value] of Object.entries(raw)) {
    if (!(BACKOFF_FIELDS as readonly string[]).includes(key))
      return { errors: [`engine.backoff.${key}: unknown field`] }
    const [min, max, expected] = BACKOFF_RANGES[key as keyof typeof BACKOFF_RANGES]
    if (typeof value !== 'number' || !(value >= min && value <= max))
      return { errors: [`engine.backoff.${key}: must be ${expected}`] }
  }
  return { value: { backoff: raw as NonNullable<EngineBlockOutcome['backoff']> } }
}

/**
 * Reads and validates the optional `engine` block.
 *
 * A malformed block is an ERROR, never a silent drop to the default: an operator who wrote
 * `{"engine":{"id":"opencde"}}` and got a Claude Code run would have no way to tell the typo
 * from a working configuration. Unknown keys are rejected too — an unrecognised field must
 * never travel on to a spawn.
 */
export function readEngineDeclaration(
  config: unknown,
  knownEngineIds: readonly string[],
): EngineBlockOutcome {
  if (!isPlainObject(config) || !('engine' in config)) return { errors: [] }

  const block = config['engine']
  if (!isPlainObject(block)) {
    return { errors: ['engine: must be an object, e.g. {"engine": {"id": "pi"}}'] }
  }

  const unknownFields = Object.keys(block).filter(
    key => !(DECLARABLE_FIELDS as readonly string[]).includes(key),
  )
  if (unknownFields.length > 0) {
    return { errors: [`engine: unknown field(s) ${unknownFields.join(', ')}`] }
  }

  const id = block['id']
  if (typeof id !== 'string' || id.trim().length === 0) {
    return { errors: ['engine.id: must be a non-empty string'] }
  }
  if (!knownEngineIds.includes(id)) {
    return {
      errors: [`engine.id: unknown engine '${id}' (supported: ${knownEngineIds.join(', ')})`],
    }
  }

  const fields = readOptionalFields(block, knownEngineIds)
  if ('errors' in fields) return fields
  return { engine: id, ...fields.value, errors: [] }
}

/** Report the first invalid optional field. */
function readOptionalFields(
  block: Record<string, unknown>,
  knownEngineIds: readonly string[],
): { value: Omit<EngineBlockOutcome, 'engine' | 'errors'> } | { errors: string[] } {
  const bin = readIdKeyedPaths(block['bin'], knownEngineIds, 'bin')
  if ('errors' in bin) return bin
  const model = readIdKeyedPaths(block['model'], knownEngineIds, 'model')
  if ('errors' in model) return model
  const idle = readIdleTimeout(block['idleTimeout'])
  if ('errors' in idle) return idle
  const backoff = readBackoff(block['backoff'])
  if ('errors' in backoff) return backoff
  const cap = block['rateLimitWaitCapMinutes']
  const value = { bin: bin.value, model: model.value, ...idle.value, ...backoff.value }
  if (cap === undefined) return { value }
  if (typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 0)
    return { errors: ['engine.rateLimitWaitCapMinutes: must be a non-negative integer of minutes'] }
  return { value: { ...value, rateLimitWaitCapMinutes: cap } }
}

/** `engine.bin` / `engine.model`: a map keyed by engine id. Absent is legal; a bad entry is not. */
function readIdKeyedPaths(
  raw: unknown,
  knownEngineIds: readonly string[],
  field: 'bin' | 'model',
): { value: Record<string, string> } | EngineBlockOutcome {
  if (raw === undefined) return { value: {} }
  if (!isPlainObject(raw)) {
    return {
      errors: [
        `engine.${field}: must be an object keyed by engine id, e.g. {"${field}": {"pi": "…"}}`,
      ],
    }
  }
  const value: Record<string, string> = {}
  for (const [key, path] of Object.entries(raw)) {
    if (!knownEngineIds.includes(key)) {
      return {
        errors: [
          `engine.${field}: unknown engine '${key}' (supported: ${knownEngineIds.join(', ')})`,
        ],
      }
    }
    if (typeof path !== 'string' || path.trim().length === 0) {
      return { errors: [`engine.${field}.${key}: must be a non-empty path`] }
    }
    value[key] = path.trim()
  }
  return { value }
}

export interface RunAgentDeclaration {
  readonly command?: string
  readonly args?: readonly string[]
  readonly model?: string
  readonly idleTimeout?: number
}

export interface RunDeclaration {
  readonly defaults?: {
    readonly engine?: string
    readonly model?: string
    readonly idleTimeout?: number
  }
  readonly agents?: Readonly<Record<string, RunAgentDeclaration>>
  readonly errors: string[]
}

/** Validate every entry, including agents unused by the selected profile. */
export function readRunDeclaration(
  config: unknown,
  knownEngineIds: readonly string[],
): RunDeclaration {
  if (!isPlainObject(config) || !('run' in config)) return { errors: [] }
  const run = config['run']
  if (!isPlainObject(run)) return { errors: ['run: must be an object'] }
  const errors: string[] = []
  for (const key of Object.keys(run))
    if (!['defaults', 'agents'].includes(key)) errors.push(`run.${key}: unknown field`)
  const defaults = run['defaults']
  const parsedDefaults = parseRunDefaults(defaults, knownEngineIds, errors)
  const agents = run['agents']
  const parsedAgents = parseRunAgents(agents, knownEngineIds, errors)
  return {
    ...(defaults !== undefined && {
      defaults: parsedDefaults as NonNullable<RunDeclaration['defaults']>,
    }),
    ...(agents !== undefined && { agents: parsedAgents }),
    errors,
  }
}

function parseRunDefaults(raw: unknown, ids: readonly string[], errors: string[]) {
  if (raw === undefined) return {}
  if (!isPlainObject(raw)) {
    errors.push('run.defaults: must be an object')
    return {}
  }
  const parsed: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(raw)) {
    const field = `run.defaults.${key}`
    const error = defaultFieldError(key, value, ids, field)
    if (error) errors.push(error)
    else parsed[key] = value as string | number
  }
  return parsed
}

function parseRunAgents(raw: unknown, ids: readonly string[], errors: string[]) {
  const parsed: Record<string, RunAgentDeclaration> = {}
  if (raw === undefined) return parsed
  if (!isPlainObject(raw)) {
    errors.push('run.agents: must be an object keyed by engine id')
    return parsed
  }
  for (const [id, agent] of Object.entries(raw)) {
    const where = `run.agents.${id}`
    if (!ids.includes(id)) {
      errors.push(`${where}: unknown engine; choose ${ids.join(' | ')}`)
      continue
    }
    if (!isPlainObject(agent)) {
      errors.push(`${where}: must be an object`)
      continue
    }
    for (const [key, value] of Object.entries(agent)) {
      const error = agentFieldError(key, value, `${where}.${key}`)
      if (error) errors.push(error)
    }
    parsed[id] = agent as RunAgentDeclaration
  }
  return parsed
}

function defaultFieldError(
  key: string,
  value: unknown,
  knownEngineIds: readonly string[],
  field: string,
): string | undefined {
  if (!['engine', 'model', 'idleTimeout'].includes(key)) return `${field}: unknown field`
  if (key === 'engine' && (typeof value !== 'string' || !knownEngineIds.includes(value)))
    return `${field}: unknown engine ${JSON.stringify(value)}; choose ${knownEngineIds.join(' | ')}`
  if (key === 'model' && (typeof value !== 'string' || !value.trim()))
    return `${field}: must be a non-empty model id`
  return timeoutFieldError(key, value, field)
}

function agentFieldError(key: string, value: unknown, field: string): string | undefined {
  if (!['command', 'args', 'model', 'idleTimeout'].includes(key)) return `${field}: unknown field`
  if ((key === 'command' || key === 'model') && (typeof value !== 'string' || !value.trim()))
    return `${field}: must be a non-empty string`
  if (key === 'args' && (!Array.isArray(value) || value.some(arg => typeof arg !== 'string')))
    return `${field}: must be an array of strings`
  return timeoutFieldError(key, value, field)
}

function timeoutFieldError(key: string, value: unknown, field: string): string | undefined {
  if (
    key === 'idleTimeout' &&
    (!Number.isInteger(value) || Number(value) <= 0 || Number(value) > MAX_TIMEOUT_SECONDS)
  )
    return `${field}: must be a positive integer of seconds at most ${MAX_TIMEOUT_SECONDS}`
  return undefined
}
