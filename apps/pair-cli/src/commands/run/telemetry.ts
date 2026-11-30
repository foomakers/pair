
export type Tokens =
  | {
      readonly freshIn: number
      readonly cachedIn: number
      readonly out: number
      readonly reasoning: number | 'not measured'
    }
  | 'not measured'

export interface EngineObservation {
  readonly sessionId?: string
  readonly tokens?: Tokens
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined

const optionalCount = (value: unknown): number | undefined =>
  value === undefined ? 0 : count(value)

function noncachedInput(input: unknown, cacheWrite: unknown): number | undefined {
  const fresh = count(input)
  const write = optionalCount(cacheWrite)
  return fresh === undefined || write === undefined ? undefined : count(fresh + write)
}

function codexTokens(usage: Record<string, unknown>): Tokens | undefined {
  const input = count(usage['input_tokens'])
  const cached = count(usage['cached_input_tokens'])
  const out = count(usage['output_tokens'])
  if (input === undefined || cached === undefined || out === undefined || cached > input)
    return undefined
  return {
    freshIn: input - cached,
    cachedIn: cached,
    out,
    reasoning: count(usage['reasoning_output_tokens']) ?? 'not measured',
  }
}

function claudeTokens(usage: Record<string, unknown>): Tokens | undefined {
  const noncached = noncachedInput(usage['input_tokens'], usage['cache_creation_input_tokens'])
  const cached = count(usage['cache_read_input_tokens'])
  const out = count(usage['output_tokens'])
  return noncached === undefined || cached === undefined || out === undefined
    ? undefined
    : { freshIn: noncached, cachedIn: cached, out, reasoning: 'not measured' }
}

function piUsage(
  event: Record<string, unknown>,
): { fresh: number; cached: number; out: number; reasoning: number | 'not measured' } | undefined {
  if (event['type'] !== 'message_end') return undefined
  const message = object(event['message'])
  if (message?.['role'] !== 'assistant') return undefined
  const usage = object(message['usage'])
  if (usage === undefined) return undefined
  const noncached = noncachedInput(usage['input'], usage['cacheWrite'])
  const cached = count(usage['cacheRead'])
  const out = count(usage['output'])
  if (noncached === undefined || cached === undefined || out === undefined) return undefined
  return { fresh: noncached, cached, out, reasoning: count(usage['reasoning']) ?? 'not measured' }
}

function sumReasoning(prior: Tokens, current: number | 'not measured'): number | 'not measured' {
  if (typeof prior === 'string') return current
  return typeof prior.reasoning === 'number' && typeof current === 'number'
    ? (count(prior.reasoning + current) ?? 'not measured')
    : 'not measured'
}

function piTokens(event: Record<string, unknown>, prior: Tokens): Tokens | undefined {
  const usage = piUsage(event)
  if (usage === undefined) return undefined
  const previous = typeof prior === 'string' ? undefined : prior
  return {
    freshIn: (previous?.freshIn ?? 0) + usage.fresh,
    cachedIn: (previous?.cachedIn ?? 0) + usage.cached,
    out: (previous?.out ?? 0) + usage.out,
    reasoning: sumReasoning(prior, usage.reasoning),
  }
}

function observedTokens(engine: string, event: Record<string, unknown>, prior: Tokens): Tokens {
  const usage = object(event['usage'])
  if (engine === 'codex' && usage !== undefined) return codexTokens(usage) ?? prior
  if (engine === 'claude' && usage !== undefined) return claudeTokens(usage) ?? prior
  if (engine === 'pi') return piTokens(event, prior) ?? prior
  return prior
}

/** Read only fields present in the engine event; never infer missing usage. */
export function observeEngineEvent(
  prior: EngineObservation,
  engine: string,
  payload: unknown,
): EngineObservation {
  const event = object(payload)
  if (event === undefined) return prior
  const sessionKey =
    engine === 'codex'
      ? 'thread_id'
      : engine === 'pi'
        ? event['type'] === 'session'
          ? 'id'
          : 'sessionId'
        : engine === 'opencode' && event['sessionID'] !== undefined
          ? 'sessionID'
          : 'session_id'
  const session = event[sessionKey]
  const sessionId = typeof session === 'string' ? session : prior.sessionId
  const previous = prior.tokens ?? 'not measured'
  return {
    ...(sessionId !== undefined && { sessionId }),
    tokens: observedTokens(engine, event, previous),
  }
}

