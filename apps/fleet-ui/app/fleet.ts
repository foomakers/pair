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

type ListedRun = Omit<Run, 'workflow'> & { workflow?: { name: string } }

export interface TokenEntry {
  source: string
  value: number | null
}

export interface Attempt {
  state: string
  round?: number
  attempt: number
  reason?: string
  summary?: string
  durationMs?: number
  tokens?: Record<'read' | 'cached' | 'written', TokenEntry>
  findingCounts?: { open: number; resolved: number; new: number }
}

export interface WorkflowStep extends Observation {
  step: string
  state: string
  summary?: string
  reason?: string
  attempts: Attempt[]
}

interface Loop {
  step: string
  round: number
  max: number
}

export interface RunDetail extends ListedRun {
  instanceId: string
  instances: string[]
  elapsedMs: number | null
  workMs: number | null
  measuredTokens: number | null
  parentRun?: string
  parentKey: string | null
  workflowProgress: (Run['progress'] & { loops: Loop[] }) | null
  loops?: Loop[]
  summary?: string
  reason?: string
  steps: WorkflowStep[]
}

const runsPath = (repo: string) => `/v1/repos/${encodeURIComponent(repo)}/runs`

export type StepLog =
  | { status: 'available' | 'partial'; runnerId: string; acquiredAt: string; text: string }
  | { status: 'unavailable'; reason: string }

export type RunScope = Pick<RunDetail, 'repo' | 'runnerId' | 'runKey' | 'instanceId'>

export async function loadLog(run: RunScope, step: string, { attempt, round }: Attempt) {
  const path = `/v1/runs/${encodeURIComponent(run.runKey)}/steps/${encodeURIComponent(step)}/log`
  const query = new URLSearchParams({
    repo: run.repo,
    instance: run.instanceId,
    attempt: String(attempt),
  })
  if (round !== undefined) query.set('round', String(round))
  const response = await fetch(`${path}?${query}`, { cache: 'no-store' })
  if (!response.ok) throw new Error()
  const log: StepLog = await response.json()
  if (log.status !== 'unavailable' && log.runnerId !== run.runnerId) throw new Error()
  return log
}

export async function loadRun(repo: string, key: string, instance: string, signal: AbortSignal) {
  const query = instance ? `?instance=${encodeURIComponent(instance)}` : ''
  const response = await fetch(`${runsPath(repo)}/${encodeURIComponent(key)}${query}`, {
    signal,
    cache: 'no-store',
  })
  if (!response.ok) throw new Error()
  const { run }: { run: RunDetail } = await response.json()
  if (run.repo !== repo || run.runKey !== key || (instance && run.instanceId !== instance))
    throw new Error()
  return run
}

async function historyFor({ repo, machines }: Overview, signal: AbortSignal) {
  const response = await fetch(runsPath(repo), { signal, cache: 'no-store' })
  if (!response.ok) throw new Error()
  const { runs }: { runs: ListedRun[] } = await response.json()
  const unsupported = new Set(
    machines.filter(m => m.protocol === 'unsupported').map(m => m.runnerId),
  )
  return runs
    .filter(run => run.repo === repo && run.state !== 'running' && !unsupported.has(run.runnerId))
    .map(({ workflow, ...run }) => ({ ...run, ...(workflow && { workflow: workflow.name }) }))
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
  historyUnavailable?: boolean
}

function selected(repos: string[], repo: string) {
  return repos.includes(repo) ? [repo] : repos
}

async function withHistory(
  entries: Overview[],
  signal: AbortSignal,
  snapshot: Snapshot & { data: FleetData },
) {
  try {
    const history = await Promise.all(entries.map(entry => historyFor(entry, signal)))
    snapshot.data.runs.push(...history.flat())
    return snapshot
  } catch {
    return { ...snapshot, historyUnavailable: true }
  }
}

export async function loadFleet(
  repo: string,
  period: Period,
  signal: AbortSignal,
  includeHistory: boolean,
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
    if (includeHistory) return withHistory(entries, signal, { repos, data })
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
