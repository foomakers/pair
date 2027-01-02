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

function validate<T extends Hub>(value: T) {
  if (value.protocol !== 1) throw new UnsupportedProtocol()
  if (value.source !== 'pair-hub' || !Number.isFinite(Date.parse(value.observedAt)))
    throw new Error()
  return value
}

async function read<T extends Hub>(path: string, signal: AbortSignal) {
  const response = await fetch(path, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error()
  return validate<T>(await response.json())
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

export interface Snapshot {
  repos: string[]
  data?: FleetData
  error?: string
  cachedAt?: number
}

function selected(repos: string[], repo: string) {
  return repos.includes(repo) ? [repo] : repos
}

export async function loadFleet(
  repo: string,
  period: Period,
  signal: AbortSignal,
): Promise<Snapshot> {
  let repos: string[] | undefined
  try {
    const catalog = await read<Catalog>('/v1/repos', signal)
    if (!Array.isArray(catalog.repos) || !catalog.repos.every(name => typeof name === 'string'))
      throw new Error()
    repos = catalog.repos
    save('fleet:repos', catalog)
    const entries = await Promise.all(
      selected(repos, repo).map(async name => {
        const path = `/v1/repos/${encodeURIComponent(name)}/overview?period=${period}`
        return checkScope(await read<Overview>(path, signal), name)
      }),
    )
    const data = combine(entries)
    for (const entry of entries) save(keyFor(entry.repo, period), entry)
    return { repos, data }
  } catch (error) {
    const names = repos ?? cached<Catalog>('fleet:repos')?.repos
    const allowed = Array.isArray(names) ? names : []
    return {
      repos: allowed,
      error: error instanceof UnsupportedProtocol ? 'Unsupported hub protocol' : 'Hub unreachable',
      ...fallback(selected(allowed, repo), period),
    }
  }
}
