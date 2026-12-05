import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeAtomic } from '../engine'
import { recordStandaloneAttempt, retainedDirectory, retainedLedgerName } from '../telemetry'
import { acquireRunLock } from './run-lock'
import { sessionFiles } from './session-files'

const directory = 'brainstorming'
const workflow = 'brainstorm'
const statuses = ['ok', 'failed', 'blocked', 'needs-decision'] as const
type Status = (typeof statuses)[number]

interface ThemeState {
  instance: string
  attempt: number
  startedAt: string
  finished?: true
}

function idFor(theme: string) {
  const slug = theme
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100)
    .replace(/-$/, '')
  if (slug === '') throw new Error('theme must contain a usable name')
  return `brainstorm-${slug}`
}

function begin(previous: ThemeState | undefined, restart: boolean): ThemeState {
  if (previous !== undefined && !restart && !previous.finished) return previous
  return {
    instance: previous === undefined || restart ? randomUUID() : previous.instance,
    attempt: previous === undefined || restart ? 1 : previous.attempt + 1,
    startedAt: new Date().toISOString(),
  }
}

export async function brainstormTelemetry(
  working: string,
  theme: string,
  event: 'start' | 'record',
  options: { restart: boolean; status?: string; engine?: string },
) {
  const run = idFor(theme)
  const root = join(working, 'runs', run)
  const stateFile = join(root, 'brainstorm-telemetry.json')
  await sessionFiles.mkdir(root, { recursive: true })
  const lock = acquireRunLock(root)
  if (lock.kind !== 'acquired') throw new Error('brainstorm telemetry is locked')
  try {
    const previous = sessionFiles.existsSync(stateFile)
      ? (JSON.parse(sessionFiles.readFileSync(stateFile)) as ThemeState)
      : undefined
    const state = event === 'start' ? begin(previous, options.restart) : previous
    if (state === undefined) throw new Error('start brainstorm telemetry before recording')
    const base = join(working, 'telemetry')
    const ledger = join(
      retainedDirectory(sessionFiles, base, directory),
      retainedLedgerName(run, state.instance),
    )
    if (event === 'record') await record(ledger, run, state, options)
    await writeAtomic(
      sessionFiles,
      stateFile,
      JSON.stringify(event === 'record' ? { ...state, finished: true } : state) + '\n',
    )
    return { enabled: true, run, ledger, instance: state.instance }
  } finally {
    lock.release()
  }
}

function record(
  ledger: string,
  run: string,
  state: ThemeState,
  options: { status?: string; engine?: string },
) {
  const status = options.status as Status
  if (!statuses.includes(status)) throw new Error(`expected status: ${statuses.join(', ')}`)
  return recordStandaloneAttempt(
    sessionFiles,
    ledger,
    { run, workflow, telemetryDirectory: directory },
    {
      number: state.attempt,
      startedAt: new Date(state.startedAt),
      status,
      engine: options.engine ?? 'unknown',
    },
  )
}
