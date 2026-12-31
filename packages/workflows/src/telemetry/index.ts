import { basename, dirname, join } from 'node:path'
import {
  identityOf,
  legacyLedgerPath,
  ensureInstance,
  requireState,
  TELEMETRY_FILE,
  writeAtomic,
  type EngineOutcome,
  type RunDirectory,
  type RunFiles,
  type RunHost,
  type RunIdentity,
  type RunEndStatus,
  type StepLaunch,
  type FindingCounts,
  type WhenDecision,
  skipReason,
} from '../engine'
import { TELEMETRY_DIRECTORY_PATTERN, type EscalationAction, type KindName } from '../grammar'
import type { StepStatus } from '../kinds'
import type { Diagnosis } from '../diagnosis'
import { migrateTelemetryStatuses } from './legacy-status'
import { lineageFile, readLedger, readLineage } from './history-format'

export { readLedger, TELEMETRY_FILE }

/** The version of the record format of a run's `telemetry.jsonl` (ADR-033). Breaking changes raise it. */
export const TELEMETRY_SCHEMA = 2

/** Where a number comes from. Never a number without its origin. */
export type TokenSource = 'measured' | 'estimated' | 'unknown'

export interface TokenEntry {
  /** `null` when the source is `unknown`. */
  readonly value: number | null
  readonly source: TokenSource
}

/** `read`: fresh input; `cached`: input served from cache; `written`: output. */
export type TokenName = 'read' | 'cached' | 'written'
export type Tokens = Readonly<Record<TokenName, TokenEntry>>

/** The usage of one step, as an engine reports it. */
export type Usage = Readonly<Record<TokenName, number>>

const UNKNOWN: TokenEntry = { value: null, source: 'unknown' }
export const UNKNOWN_TOKENS: Tokens = { read: UNKNOWN, cached: UNKNOWN, written: UNKNOWN }

export const measured = (usage: Usage): Tokens => ({
  read: { value: usage.read, source: 'measured' },
  cached: { value: usage.cached, source: 'measured' },
  written: { value: usage.written, source: 'measured' },
})

const fromText = (text: string): TokenEntry => ({
  value: Math.ceil(text.length / 4),
  source: 'estimated',
})

/**
 * The fallback of a host that cannot measure: a quarter of the characters of the message sent to
 * the step and of the agent's final message. A lower bound: the text does not show file reads,
 * tool calls or reasoning, and nothing in it tells what the cache served.
 */
export const estimated = (sent: string, final: string): Tokens => ({
  read: fromText(sent),
  cached: UNKNOWN,
  written: fromText(final),
})

export type TelemetryHost = RunHost

type LedgerIdentity = Omit<RunIdentity, 'card'> & { card?: string; telemetryDirectory?: string }

export interface EscalationTelemetry {
  readonly status: EngineOutcome['status']
  readonly do: EscalationAction
}

/** Ownership of usage already in a step row, including time added by a later settlement. */
interface FactorySpend {
  readonly id: string
  readonly durationMs: number
  readonly includesTokens?: true
}

export type TelemetryRun = RunDirectory & { readonly factorySpendId?: string | undefined }

/** One step execution or loop exhaustion. A re-executed step has one record per execution. */
export interface StepTelemetry extends LedgerIdentity {
  readonly type: 'step'
  readonly schema: typeof TELEMETRY_SCHEMA
  readonly step: string
  readonly kind: KindName | 'loop'
  readonly uses: string
  readonly host: TelemetryHost
  readonly engine: string
  readonly model?: string
  readonly effort?: string
  readonly startedAt: string
  readonly durationMs: number
  readonly tokens: Tokens
  readonly factorySpend?: readonly FactorySpend[]
  /** Present when a token entry is estimated: how, and what the estimate does not see. */
  readonly estimate?: 'lower-bound-from-text'
  readonly status: StepStatus | 'exhausted' | 'skipped'
  readonly reason?: string
  readonly diagnosis?: Diagnosis
  readonly escalate?: EscalationTelemetry
  /** The execution number of this step in the run. */
  readonly attempt: number
  readonly round?: number
  readonly findingCounts?: FindingCounts | undefined
  /** Why the step ran or was skipped: the `when` decision, declared scalars only (ADR-033 allow-list). */
  readonly decision?: WhenDecision
}

/** A sum of entries: an estimate when any summed entry is one. */
export interface TokenSum extends TokenEntry {
  /** Unknown executions (`step#attempt`) or components, omitted from the sum. */
  readonly unknown?: readonly string[]
}

/** The closing record of a run. Its totals count step executions, excluding loop exhaustion records. */
export interface RunTelemetry extends LedgerIdentity {
  readonly type: 'run'
  readonly schema: typeof TELEMETRY_SCHEMA
  readonly status: RunEndStatus
  readonly historical?: true
  readonly durationMs: number
  readonly tokens: Readonly<Record<TokenName, TokenSum>>
  /** The number of step executions. */
  readonly steps: number
}

export interface SupervisorTelemetry extends LedgerIdentity {
  readonly type: 'supervisor'
  readonly schema: typeof TELEMETRY_SCHEMA
  readonly directive?: unknown
  readonly durationMs: number
  readonly tokens: Tokens
}

interface ReopenTelemetry extends LedgerIdentity {
  readonly type: 'reopen'
  readonly schema: typeof TELEMETRY_SCHEMA
  readonly durationMs: 0
}

type TelemetryRow = StepTelemetry | SupervisorTelemetry | RunTelemetry | ReopenTelemetry

const isUsageRow = (row: TelemetryRow): row is StepTelemetry | SupervisorTelemetry =>
  row.type === 'step' || row.type === 'supervisor'

/** What a host knows about one step execution or loop exhaustion. */
export interface StepExecution {
  readonly step: Pick<StepLaunch, 'id' | 'uses' | 'attempt' | 'round' | 'pendingResult'> & {
    readonly kind: StepTelemetry['kind']
  }
  readonly host: TelemetryHost
  /** The engine, model and effort actually used. */
  readonly settings: {
    readonly engine: string
    readonly model?: string | undefined
    readonly effort?: string | undefined
  }
  readonly startedAt: Date
  readonly durationMs: number
  readonly tokens: Tokens
  readonly status: StepTelemetry['status']
  readonly reason?: string
  readonly diagnosis?: Diagnosis
  readonly escalate?: EscalationTelemetry
  readonly findingCounts?: FindingCounts | undefined
  readonly decision?: WhenDecision | undefined
}

/** A step passed over by its `when`: one row, no tokens, the decision that skipped it. */
export const skippedExecution = (
  skipped: { id: string; kind: KindName; decision: WhenDecision },
  host: TelemetryHost,
  at: Date,
): StepExecution => ({
  step: {
    id: skipped.id,
    kind: skipped.kind,
    uses: '',
    attempt: skipped.decision.attempt,
    ...(skipped.decision.round !== undefined && { round: skipped.decision.round }),
  },
  host,
  settings: { engine: 'pair' },
  startedAt: at,
  durationMs: 0,
  tokens: { read: UNKNOWN, cached: UNKNOWN, written: UNKNOWN },
  status: 'skipped',
  reason: skipReason(skipped.decision),
  decision: skipped.decision,
})

export function retainedLedgerName(run: string, instance: string | undefined): string {
  if (
    !/^[\w][\w.-]*$/.test(run) ||
    instance === undefined ||
    !/^[\w][\w-]*$/.test(instance) ||
    instance.includes('--')
  ) {
    throw new Error('invalid telemetry run or instance identifier')
  }
  return `${run}--${instance}.jsonl`
}

export const isTelemetryDirectory = (name: string) =>
  new RegExp(TELEMETRY_DIRECTORY_PATTERN).test(name)

export function retainedDirectory(files: RunFiles, root: string, name: string | undefined) {
  if (name === undefined) return root
  if (!isTelemetryDirectory(name)) throw new Error('invalid telemetryDirectory')
  const path = join(root, name)
  if (
    files.realpathSync !== undefined &&
    files.existsSync(path) &&
    files.realpathSync(path) !== join(files.realpathSync(root), name)
  )
    throw new Error('telemetryDirectory must be a physical child of the telemetry root')
  return path
}

function fileOf(run: RunDirectory) {
  if (run.telemetryRoot === undefined) return join(run.dir, TELEMETRY_FILE)
  const { telemetryDirectory, instanceId } = requireState(run)
  return join(
    retainedDirectory(run.files, run.telemetryRoot, telemetryDirectory),
    retainedLedgerName(basename(run.dir), instanceId),
  )
}

function ledgerIdentity(run: RunDirectory): LedgerIdentity {
  const { telemetryDirectory } = requireState(run)
  return { ...identityOf(run), ...(telemetryDirectory !== undefined && { telemetryDirectory }) }
}

/** Copy once under the owning run lock. The retained byte prefix is evidence for bulk import. */
export async function adoptLegacyLedger(run: RunDirectory): Promise<void> {
  if (run.telemetryRoot === undefined) return
  await ensureInstance(run, requireState(run))
  const source = legacyLedgerPath(run)
  if (source === undefined) return
  const path = fileOf(run)
  const raw = run.files.readFileSync(source)
  const { bytes, records, sha256 } = readLedger(Buffer.from(raw))
  const current = run.files.existsSync(path) ? run.files.readFileSync(path) : undefined
  if (current !== undefined && !current.startsWith(raw))
    throw new Error('legacy and retained workflow ledgers conflict')
  await run.files.mkdir(dirname(path), { recursive: true })
  if (current === undefined) await writeAtomic(run.files, path, raw)
  await recordLegacyLineage(run, path, { source, bytes, records, sha256 })
}

async function recordLegacyLineage(
  run: RunDirectory,
  path: string,
  evidence: ReturnType<typeof readLineage>['sources'][number],
) {
  const ledger = basename(path)
  const metadata = lineageFile(run.telemetryRoot ?? dirname(path), ledger)
  const sources = run.files.existsSync(metadata)
    ? readLineage(run.files.readFileSync(metadata), ledger).sources
    : []
  if (sources.some(one => one.source === evidence.source && one.sha256 === evidence.sha256)) return
  await run.files.mkdir(dirname(metadata), { recursive: true })
  await writeAtomic(
    run.files,
    metadata,
    JSON.stringify({ ledger, sources: [...sources, evidence] }) + '\n',
  )
}

const rawRows = new WeakMap<TelemetryRow, string>()

function retainedRows(text: string): TelemetryRow[] {
  const records = []
  let bytes = ''
  for (const chunk of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    bytes += chunk
    if (chunk.trim() === '') continue
    const record = JSON.parse(chunk) as TelemetryRow
    rawRows.set(record, bytes)
    records.push(record)
    bytes = ''
  }
  const last = records.at(-1)
  if (last !== undefined && bytes !== '') rawRows.set(last, `${rawRows.get(last) ?? ''}${bytes}`)
  return records
}

/** The step records of the run. A closing record is of a run that ended: it goes when the run moves again. */
function recordsOf(run: RunDirectory): TelemetryRow[] {
  if (!run.files.existsSync(fileOf(run))) return []
  const text = run.files.readFileSync(fileOf(run))
  if (run.telemetryRoot !== undefined) return retainedRows(text)
  return migrateTelemetryStatuses(text)
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as TelemetryRow)
    .filter(record => record.type !== 'run' || record.status === 'parked')
}

const stepsOf = (run: RunDirectory): StepTelemetry[] =>
  recordsOf(run).filter((record): record is StepTelemetry => record.type === 'step')

// An arbitrary line can be a prompt or an unlabelled credential. Keep only complete, known-safe
// messages in telemetry. The local run diagnosis still carries the original text for debugging.
const SAFE_DIAGNOSTICS = new Set([
  'Connection refused',
  'Connection reset by peer',
  'Permission denied',
  'No space left on device',
  'no terminal event in the engine stream (fail-closed: the exit code is never consulted)',
])

const safeDiagnostic = (text: string): string => (SAFE_DIAGNOSTICS.has(text) ? text : '[redacted]')

/** Render watchdog facts without forwarding detail that may contain engine text. */
function safeTimeout({ kind, timeoutSeconds }: Diagnosis) {
  if (timeoutSeconds === undefined || !Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0)
    return undefined
  if (kind === 'timeout')
    return {
      timeoutSeconds,
      detail: `stalled: no terminal event within ${timeoutSeconds}s — the engine was stopped`,
    }
  if (kind === 'idle')
    return { timeoutSeconds, detail: `timed out (idle): no engine event for ${timeoutSeconds}s` }
  return undefined
}

function telemetryLine(record: TelemetryRow): string {
  if (record.type !== 'step' || record.diagnosis === undefined) return JSON.stringify(record)
  const { kind, detail, exitCode, signal, elapsedMs, stderrTail } = record.diagnosis
  return JSON.stringify({
    ...record,
    diagnosis: {
      kind,
      ...(safeTimeout(record.diagnosis) ?? { detail: safeDiagnostic(detail) }),
      exitCode,
      signal,
      elapsedMs,
      stderrTail: stderrTail.map(safeDiagnostic),
    },
  })
}

async function write(run: RunDirectory, records: readonly TelemetryRow[]) {
  const file = fileOf(run)
  if (run.telemetryRoot !== undefined) await run.files.mkdir(dirname(file), { recursive: true })
  await writeRows(run.files, file, records)
}

function writeRows(files: RunFiles, file: string, records: readonly TelemetryRow[]) {
  return writeAtomic(
    files,
    file,
    records
      .map(record => {
        const raw = rawRows.get(record) ?? telemetryLine(record)
        return raw.endsWith('\n') ? raw : `${raw}\n`
      })
      .join(''),
    {
      preserveMode: true,
    },
  )
}

export async function recordStandaloneAttempt(
  files: RunFiles,
  file: string,
  identity: Omit<LedgerIdentity, 'card'>,
  attempt: { number: number; startedAt: Date; status: StepExecution['status']; engine: string },
) {
  const records = files.existsSync(file) ? retainedRows(files.readFileSync(file)) : []
  const steps = records.filter((row): row is StepTelemetry => row.type === 'step')
  if (steps.some(step => step.attempt === attempt.number)) return
  const step = stepRecord(identity, {
    step: {
      id: 'brainstorm',
      kind: 'brainstorm',
      uses: 'pair-process-brainstorm',
      attempt: attempt.number,
    },
    startedAt: attempt.startedAt,
    durationMs: Math.max(0, Date.now() - attempt.startedAt.getTime()),
    status: attempt.status,
    host: 'session',
    settings: { engine: attempt.engine },
    tokens: { read: UNKNOWN, cached: UNKNOWN, written: UNKNOWN },
  })
  const ending =
    attempt.status === 'ok' ? 'done' : attempt.status === 'failed' ? 'failed' : 'parked'
  await files.mkdir(dirname(file), { recursive: true })
  await writeRows(files, file, [
    ...records,
    step,
    closingRecord(identity, [...steps, step], ending),
  ])
}

export async function recordSupervisor(
  run: RunDirectory,
  execution: Pick<SupervisorTelemetry, 'directive' | 'durationMs' | 'tokens'>,
): Promise<void> {
  const directive = execution.directive
  const action =
    directive && typeof directive === 'object' && 'do' in directive ? directive.do : undefined
  const safe =
    typeof action === 'string' &&
    ['retry', 'continue', 'wait', 'kill', 'park', 'ask-human'].includes(action)
      ? { do: action }
      : undefined
  await write(run, [
    ...recordsOf(run),
    {
      type: 'supervisor',
      schema: TELEMETRY_SCHEMA,
      ...ledgerIdentity(run),
      ...execution,
      directive: safe,
    },
  ])
}

function initialFactorySpend(
  id: string | undefined,
  durationMs: number,
): Pick<StepTelemetry, 'factorySpend'> {
  return id === undefined ? {} : { factorySpend: [{ id, durationMs, includesTokens: true }] }
}

function stepRecord(
  identity: LedgerIdentity,
  execution: StepExecution,
  factorySpendId?: string,
): StepTelemetry {
  const { step, settings, tokens, reason, escalate, diagnosis, findingCounts, decision } = execution
  const isEstimate = Object.values(tokens).some(entry => entry.source === 'estimated')
  return {
    type: 'step',
    schema: TELEMETRY_SCHEMA,
    ...identity,
    step: step.id,
    kind: step.kind,
    uses: step.uses,
    host: execution.host,
    engine: settings.engine,
    ...(settings.model !== undefined && { model: settings.model }),
    ...(settings.effort !== undefined && { effort: settings.effort }),
    startedAt: execution.startedAt.toISOString(),
    durationMs: execution.durationMs,
    tokens,
    ...initialFactorySpend(factorySpendId, execution.durationMs),
    ...(isEstimate && { estimate: 'lower-bound-from-text' as const }),
    status: execution.status,
    ...(reason !== undefined && { reason }),
    ...(diagnosis !== undefined && { diagnosis }),
    ...(escalate !== undefined && { escalate }),
    attempt: step.attempt,
    ...(step.round !== undefined && { round: step.round }),
    ...(findingCounts !== undefined && { findingCounts }),
    ...(decision !== undefined && { decision }),
  }
}

const attemptKey = (id: string, attempt: number, round?: number) =>
  JSON.stringify([id, attempt, round])

/** The row of a parked result once it settles: a new outcome, the usage measured when it was parked. */
const settledRow = (
  parked: StepTelemetry,
  { durationMs, status, reason, escalate, findingCounts }: StepTelemetry,
  factorySpendId: string | undefined,
): StepTelemetry => ({
  ...parked,
  durationMs: parked.durationMs + durationMs,
  ...(factorySpendId !== undefined &&
    durationMs > 0 && {
      factorySpend: [...(parked.factorySpend ?? []), { id: factorySpendId, durationMs }],
    }),
  status,
  ...(reason !== undefined && { reason }),
  ...(escalate !== undefined && { escalate }),
  ...(findingCounts !== undefined && { findingCounts }),
})

/** Appends a step record, settles a parked one, or adds its escalation to a fault recovered before settlement. */
export async function recordStep(run: TelemetryRun, execution: StepExecution): Promise<void> {
  const records = recordsOf(run)
  const steps = records.filter((row): row is StepTelemetry => row.type === 'step')
  const record = stepRecord(ledgerIdentity(run), execution, run.factorySpendId)
  const key = attemptKey(record.step, record.attempt, record.round)
  // No row when the start that parked the result ran without telemetry.
  const parked =
    execution.step.pendingResult &&
    steps.find(row => attemptKey(row.step, row.attempt, row.round) === key)
  if (parked) {
    const settled = settledRow(parked, record, run.factorySpendId)
    return write(
      run,
      records.map(row => (row === parked ? settled : row)),
    )
  }
  if (record.diagnosis !== undefined) {
    const existing = steps.find(
      row => row.diagnosis !== undefined && attemptKey(row.step, row.attempt, row.round) === key,
    )
    if (existing !== undefined) {
      const { escalate } = record
      if (
        escalate !== undefined &&
        existing.escalate === undefined &&
        run.telemetryRoot === undefined
      )
        await write(
          run,
          records.map(row => (row === existing ? { ...row, escalate } : row)),
        )
      return
    }
  }
  await write(run, [...records, record])
}

type RecoveredFault = Omit<StepExecution, 'durationMs' | 'tokens'> & { diagnosis: Diagnosis }

/** An interrupted process has measured elapsed time and no recoverable token measurement. */
export function recoveredExecution(fault: RecoveredFault): StepExecution {
  return {
    ...fault,
    durationMs: fault.diagnosis.elapsedMs,
    tokens: { read: UNKNOWN, cached: UNKNOWN, written: UNKNOWN },
  }
}

/** Backfills diagnoses saved before a telemetry write, keeping existing metered rows. */
export async function recordMissingFaultSteps(
  run: TelemetryRun,
  faults: Iterable<RecoveredFault>,
  terminal?: RunEndStatus,
): Promise<void> {
  const recovered = [...faults]
  if (recovered.length === 0) return
  const steps = stepsOf(run)
  const recorded = new Set(
    steps
      .filter(row => row.diagnosis !== undefined)
      .map(row => attemptKey(row.step, row.attempt, row.round)),
  )
  const missing = recovered.filter(
    ({ step }) => !recorded.has(attemptKey(step.id, step.attempt, step.round)),
  )
  if (missing.length === 0 && terminal === undefined) return
  const retained = recordsOf(run)
  const last = retained.at(-1)
  if (missing.length === 0 && last?.type === 'run' && last.status === terminal) return
  const repaired = [
    ...retained,
    ...missing.map(fault =>
      stepRecord(ledgerIdentity(run), recoveredExecution(fault), run.factorySpendId),
    ),
  ]
  await write(
    run,
    terminal === undefined
      ? repaired
      : [...repaired, closingRecord(ledgerIdentity(run), repaired.filter(isUsageRow), terminal)],
  )
}

function sumEntries(entries: [string, TokenEntry][]): TokenSum {
  const known = entries.map(([, entry]) => entry).filter(entry => entry.value !== null)
  const unknown = entries.filter(([, entry]) => entry.value === null).map(([name]) => name)
  const listed = unknown.length > 0 ? { unknown } : {}
  if (known.length === 0) return { ...UNKNOWN, ...listed }
  return {
    value: known.reduce((sum, entry) => sum + (entry.value ?? 0), 0),
    source: known.every(entry => entry.source === 'measured') ? 'measured' : 'estimated',
    ...listed,
  }
}

/** All known tokens charged for one execution, with the source and missing components. */
export function tokenTotal(tokens: Tokens): TokenSum {
  return sumEntries(Object.entries(tokens))
}

function sumOf(name: TokenName, steps: readonly (StepTelemetry | SupervisorTelemetry)[]): TokenSum {
  return sumEntries(
    steps.map(step => [
      step.type === 'step' ? `${step.step}#${String(step.attempt)}` : 'supervisor',
      step.tokens?.[name] ?? UNKNOWN,
    ]),
  )
}

/** Writes a completed run's outcome and the totals of its step executions. */
export async function closeRun(run: RunDirectory, status: RunTelemetry['status']): Promise<void> {
  const records = recordsOf(run)
  if (status === 'parked' && records.at(-1)?.type === 'run') return
  await write(run, [
    ...records,
    closingRecord(ledgerIdentity(run), records.filter(isUsageRow), status),
  ])
}

function closingRecord(
  identity: LedgerIdentity,
  steps: readonly (StepTelemetry | SupervisorTelemetry)[],
  status: RunTelemetry['status'],
): RunTelemetry {
  // A step passed over by its `when` is a decision row, not an execution.
  const executions = steps.filter(
    step =>
      step.type !== 'step' ||
      (step.kind !== 'loop' && !(step.status === 'skipped' && step.decision !== undefined)),
  )
  return {
    type: 'run',
    schema: TELEMETRY_SCHEMA,
    ...identity,
    status,
    durationMs: executions.reduce((sum, step) => sum + step.durationMs, 0),
    tokens: {
      read: sumOf('read', executions),
      cached: sumOf('cached', executions),
      written: sumOf('written', executions),
    },
    steps: executions.filter(step => step.type === 'step').length,
  }
}

/**
 * An unmetered resume can supersede an earlier closing without creating a ledger.
 */
export async function reopenRun(run: RunDirectory): Promise<void> {
  if (!run.files.existsSync(fileOf(run))) return
  const records = recordsOf(run)
  if (run.telemetryRoot === undefined) {
    await write(
      run,
      records.map(record => (record.type === 'run' ? { ...record, historical: true } : record)),
    )
    return
  }
  const last = records.filter(row => row.type !== 'supervisor').at(-1)
  if (last?.type !== 'run' || last.historical) return
  await write(run, [
    ...records,
    { type: 'reopen', schema: TELEMETRY_SCHEMA, ...ledgerIdentity(run), durationMs: 0 },
  ])
}
