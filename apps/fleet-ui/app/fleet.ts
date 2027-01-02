export type Period = 'day' | 'week'

interface Observation {
  observedAt: string
  source: string
}

export interface Machine extends Observation {
  runnerId: string
  protocol: number | 'unsupported'
  state: 'online' | 'offline' | 'stale'
  lastContact: string
  slots?: number
  engines?: string[]
  cliVersion?: string
}

interface Activity extends Observation {
  repo: string
  runnerId: string
  runId: string
  runKey: string
  card?: string
  workflow?: string
  state: string
}

export interface Run extends Activity {
  startedAt?: string
  progress: { done: number; total: number }
}

export interface RequestStep extends Activity {
  step: string
}

export interface Bucket {
  start: string
  measured: number
  estimated: number
  unknown: number
}

interface Hub extends Observation {
  protocol: number
}

interface Catalog extends Hub {
  repos: string[]
}

interface Overview extends Hub {
  repo: string
  machines: Machine[]
  runs: Run[]
  attention: RequestStep[]
  tokens: Bucket[]
}

function combine(entries: Overview[]) {
  const machines = new Map<string, Machine>()
  const tokens = new Map<string, Bucket>()
  for (const entry of entries) {
    for (const machine of entry.machines) machines.set(machine.runnerId, machine)
    for (const { start, measured, estimated, unknown } of entry.tokens) {
      const bucket = tokens.get(start) ?? { start, measured: 0, estimated: 0, unknown: 0 }
      bucket.measured += measured
      bucket.estimated += estimated
      bucket.unknown += unknown
      tokens.set(start, bucket)
    }
  }
  return {
    machines: [...machines.values()],
    runs: entries.flatMap(entry => entry.runs),
    attention: entries
      .flatMap(entry => entry.attention)
      .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt)),
    tokens: [...tokens.values()].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)),
  }
}

export type FleetData = ReturnType<typeof combine>

class UnsupportedProtocol extends Error {}
class SessionExpired extends Error {}
class RateLimited extends Error {
  constructor(readonly seconds: number) {
    super('GitHub rate limit reached')
  }
}

function validate<T extends Hub>(value: T) {
  if (value.protocol !== 1) throw new UnsupportedProtocol()
  if (value.source !== 'pair-hub' || !Number.isFinite(Date.parse(value.observedAt)))
    throw new Error()
  return value
}

async function request<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, cache: 'no-store' })
  if (response.status === 401) throw new SessionExpired()
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'))
    throw new RateLimited(Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 60)
  }
  if (!response.ok) throw new Error()
  return response.json()
}

async function read<T extends Hub>(path: string, signal: AbortSignal) {
  return validate(await request<T>(path, signal))
}

function save(key: string, value: Hub) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be disabled or full. Live reads still work.
  }
}

function cached<T extends Hub>(key: string) {
  try {
    return validate<T>(JSON.parse(localStorage.getItem(key) ?? 'null'))
  } catch {
    return undefined
  }
}

function checkScope(value: Overview, repo: string) {
  if (
    value.repo !== repo ||
    ![value.machines, value.tokens, value.runs, value.attention].every(Array.isArray)
  )
    throw new Error()
  if ([...value.runs, ...value.attention].some(run => run.repo !== repo)) throw new Error()
  return value
}

const keyFor = (repo: string, period: Period) => `fleet:${repo}:${period}`

function fallback(repos: string[], period: Period) {
  try {
    const entries = repos.map(repo => {
      const value = cached<Overview>(keyFor(repo, period))
      if (!value) throw new Error()
      return checkScope(value, repo)
    })
    if (!entries.length) return
    return {
      data: combine(entries),
      cachedAt: Math.min(...entries.map(entry => Date.parse(entry.observedAt))),
    }
  } catch {
    return undefined
  }
}

interface Identity {
  mode: 'local' | 'hosted'
  login: string
}

export interface Snapshot {
  repos: string[]
  user?: Identity
  expired?: boolean
  data?: FleetData
  error?: string
  retryAfter?: number
  paused?: boolean
  cachedAt?: number
}

function selected(repos: string[], repo: string) {
  return repos.includes(repo) ? [repo] : repos
}

async function identify(signal: AbortSignal): Promise<Identity> {
  const { mode, login } = await request<Identity>('/v1/me', signal)
  if (!['local', 'hosted'].includes(mode) || typeof login !== 'string') throw new Error()
  return { mode, login }
}

async function readCatalog(signal: AbortSignal) {
  const catalog = await read<Catalog>('/v1/repos', signal)
  if (!Array.isArray(catalog.repos) || !catalog.repos.every(name => typeof name === 'string'))
    throw new Error()
  return catalog
}

function offline(repo: string, period: Period, error: string, repos?: string[]): Snapshot {
  const names = repos ?? cached<Catalog>('fleet:repos')?.repos
  if (!Array.isArray(names)) return { repos: [], error }
  return {
    user: { mode: 'local', login: 'local' },
    repos: names,
    error,
    ...fallback(selected(names, repo), period),
  }
}

// Hosted hubs require HTTPS. Only a local loopback origin can reload offline.
function isLocalOrigin() {
  return (
    location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  )
}

export async function loadFleet(
  repo: string,
  period: Period,
  signal: AbortSignal,
): Promise<Snapshot> {
  let user: Snapshot['user']
  let repos: string[] | undefined
  try {
    user = await identify(signal)
    const catalog = await readCatalog(signal)
    repos = catalog.repos
    const entries = await Promise.all(
      selected(repos, repo).map(async name => {
        const path = `/v1/repos/${encodeURIComponent(name)}/overview?period=${period}`
        return checkScope(await read<Overview>(path, signal), name)
      }),
    )
    const data = combine(entries)
    if (user.mode === 'local') {
      save('fleet:repos', catalog)
      for (const entry of entries) save(keyFor(entry.repo, period), entry)
    }
    return { user, repos, data }
  } catch (error) {
    if (error instanceof SessionExpired) return { repos: [], expired: true }
    if (error instanceof RateLimited) {
      return { repos: [], error: error.message, retryAfter: error.seconds }
    }
    const message =
      error instanceof UnsupportedProtocol ? 'Unsupported hub protocol' : 'Hub unreachable'
    if (user?.mode === 'hosted') return { user, repos: [], error: message }
    if (!isLocalOrigin()) return { repos: [], error: message }
    return offline(repo, period, message, repos)
  }
}
