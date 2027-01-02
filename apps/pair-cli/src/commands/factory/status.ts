import { basename, join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import {
  isTelemetryDirectory,
  readFactoryRecord,
  readLedger,
  retainedLedgerName,
  tokenTotal,
  UNKNOWN_TOKENS,
  type FactorySkip,
  type FactoryStart,
  type FactoryStartResult,
  type ResolvedFactoryLine,
  type StepTelemetry,
} from '@pair/workflows'
import { readFactoryLineLock, scheduleFactoryLine, type FactoryLineLocation } from './tick'
import { installedTimer } from './timer'

type TimerStatus =
  | { installed: boolean; interval: number | null }
  | { installed: null; interval: null; error: string }
type Spend = { durationMs: number | null; tokens: { value: number | null; incomplete: boolean } }
type StartStatus = Pick<FactoryStart, 'startedAt' | 'cardIds' | 'stopReason'> & {
  result: FactoryStartResult | 'running'
  spend: Spend
}
type Limits = NonNullable<ResolvedFactoryLine['limits']> | null
type SpendStep = {
  durationMs: number
  tokens?: ReturnType<typeof tokenTotal>
}
type LedgerRow = ReturnType<typeof readLedger>['rows'][number] &
  Partial<Pick<StepTelemetry, 'factorySpend' | 'kind' | 'startedAt' | 'tokens'>>
type CardSpend = Map<string, SpendStep[]>
type LedgerSteps = { byLedger: Map<string, LedgerRow[]>; byStart: Map<string, CardSpend> }

type LineStatus = {
  name: string
  startRule: ResolvedFactoryLine['on']
  cron: string | null
  timezone: string | null
  nextDue: string | null
  activeRun: { pid: number } | null
  limits: Limits
  starts: StartStatus[]
  lastSkip: FactorySkip | null
  error?: string
}

function entries(fs: FileSystemService, directory: string) {
  try {
    return fs.readdirSync(directory)
  } catch {
    return []
  }
}

function retainedLedger(fs: FileSystemService, path: string) {
  const bytes = fs.readFileBytesSync(path)
  try {
    return readLedger(bytes)
  } catch (error) {
    const end = bytes.lastIndexOf(0x0a) + 1
    if (end === bytes.length || end === 0) throw error
    // A concurrent write may leave a partial final row.
    return readLedger(bytes.subarray(0, end))
  }
}

function ledgerFiles(fs: FileSystemService, root: string): string[] {
  return entries(fs, root).flatMap(entry => {
    const path = join(root, entry.name)
    if (entry.isFile()) return [path]
    if (!entry.isDirectory() || !isTelemetryDirectory(entry.name)) return []
    return entries(fs, path)
      .filter(child => child.isFile())
      .map(child => join(path, child.name))
  })
}

function spendStep(
  row: LedgerRow,
  card: string,
  window: { from: number; until: number },
  durationMs = row.durationMs,
): SpendStep[] {
  if (row.card !== card) return []
  if (!isSpendStep(row)) return []
  const startedAt = Date.parse(row.startedAt ?? '')
  if (!(startedAt >= window.from && startedAt <= window.until)) return []
  return [
    {
      durationMs,
      tokens: tokenTotal({ ...UNKNOWN_TOKENS, ...row.tokens }),
    },
  ]
}

const isSpendStep = (row: LedgerRow) =>
  row.kind !== 'loop' && !(row.status === 'skipped' && row.decision !== undefined)

function validFactorySpend(
  spend: NonNullable<StepTelemetry['factorySpend']>[number],
  durationMs: number,
) {
  return (
    typeof spend?.id === 'string' &&
    Number.isFinite(spend.durationMs) &&
    spend.durationMs >= 0 &&
    spend.durationMs <= durationMs
  )
}

function indexFactorySpend(row: LedgerRow, byStart: LedgerSteps['byStart']) {
  if (row.card === undefined || !isSpendStep(row) || !Array.isArray(row.factorySpend)) return
  for (const spend of row.factorySpend) {
    if (!validFactorySpend(spend, row.durationMs)) continue
    const cards = byStart.get(spend.id) ?? new Map<string, SpendStep[]>()
    byStart.set(spend.id, cards)
    const steps = cards.get(row.card) ?? []
    cards.set(row.card, steps)
    steps.push({
      durationMs: spend.durationMs,
      ...(spend.includesTokens === true && {
        tokens: tokenTotal({ ...UNKNOWN_TOKENS, ...row.tokens }),
      }),
    })
  }
}

function readSpendSteps(fs: FileSystemService, root: string): LedgerSteps {
  const steps: LedgerSteps = { byLedger: new Map(), byStart: new Map() }
  for (const path of ledgerFiles(fs, root)) {
    const name = basename(path)
    const split = name.lastIndexOf('--')
    if (!name.endsWith('.jsonl') || split <= 0 || steps.byLedger.has(name)) continue
    try {
      const { run, rows } = retainedLedger(fs, path)
      if (name !== retainedLedgerName(run, name.slice(split + 2, -'.jsonl'.length))) continue
      const stepRows = rows.filter(row => row.type === 'step')
      steps.byLedger.set(name, stepRows)
      for (const row of stepRows) indexFactorySpend(row, steps.byStart)
    } catch {
      // An unavailable ledger cannot supply spend for this status read.
    }
  }
  return steps
}

function stepsWithinStart(start: FactoryStart, getSteps: () => LedgerSteps): SpendStep[][] {
  if (start.spendId !== undefined) {
    const cards = getSteps().byStart.get(start.spendId)
    const allCards = new Set([...start.cardIds, ...(cards?.keys() ?? [])])
    return Array.from(allCards, card => cards?.get(card) ?? [])
  }
  if (!start.stepRanges?.length) return []
  // Without an end time, the saved row bounds still exclude later runs on the same card.
  const window = {
    from: Date.parse(start.startedAt),
    until: start.endedAt === undefined ? Infinity : Date.parse(start.endedAt),
  }
  const ledgers = getSteps().byLedger
  const cardsWithoutRanges = new Set(start.cardIds)
  const ranges = start.stepRanges.flatMap(
    ({ card, ledger, from: first, to, durations, settledMs }) => {
      cardsWithoutRanges.delete(card)
      const rows = ledgers.get(ledger) ?? []
      const steps = rows
        .slice(first, to)
        .flatMap((row, index) => spendStep(row, card, window, durations?.[index]))
      if (settledMs !== undefined && rows[first - 1]?.card === card)
        steps.push({ durationMs: settledMs })
      return rows.length < to ? [steps, []] : [steps]
    },
  )
  return [...ranges, ...Array.from(cardsWithoutRanges, () => [])]
}

function startSpend(groups: readonly SpendStep[][]): Spend {
  const steps = groups.flat()
  let durationMs = 0
  let value: number | null = null
  let incomplete = groups.some(group => group.length === 0)
  for (const step of steps) {
    durationMs += step.durationMs
    if (step.tokens?.value != null) value = (value ?? 0) + step.tokens.value
    incomplete ||= step.tokens?.unknown !== undefined
  }
  return {
    durationMs: steps.length === 0 ? null : durationMs,
    tokens: { value, incomplete: incomplete || value === null },
  }
}

function readStatusRecord(
  fs: FileSystemService,
  at: FactoryLineLocation,
): ReturnType<typeof readFactoryRecord> & { error?: string } {
  try {
    return readFactoryRecord(fs, at)
  } catch (error) {
    return { starts: [], error: error instanceof Error ? error.message : String(error) }
  }
}

function scheduleStatus(
  definition: ResolvedFactoryLine,
  state: Parameters<typeof scheduleFactoryLine>[1],
) {
  const { on, cron, timezone } = definition
  if (cron === undefined)
    return { cron: null, timezone: null, nextDue: on === 'manual' ? 'manual' : null }
  const { nextAt } = scheduleFactoryLine({ ...definition, cron }, state)
  return {
    cron,
    timezone: timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    nextDue: new Date(nextAt).toISOString(),
  }
}

function lineStatus(
  fs: FileSystemService,
  at: FactoryLineLocation,
  definition: ResolvedFactoryLine,
  { now, count, getSteps }: { now: number; count: number; getSteps: () => LedgerSteps },
): LineStatus {
  const { starts, lastSkip, error } = readStatusRecord(fs, at)
  const lock = readFactoryLineLock(fs, at)
  const holder = lock?.state === 'alive' ? lock : undefined
  const acquiredAt = Date.parse(holder?.acquiredAt ?? '')
  return {
    name: at.line,
    startRule: definition.on,
    ...scheduleStatus(definition, { starts, now, lock }),
    activeRun: holder === undefined ? null : { pid: holder.pid },
    limits: definition.limits ?? null,
    starts: starts
      .slice(-count)
      .reverse()
      .map((start, index) => {
        const { startedAt, result } = start
        // A new lock can be visible before its start is appended.
        const running =
          index === 0 &&
          holder !== undefined &&
          (!Number.isFinite(acquiredAt) || Date.parse(startedAt) >= acquiredAt)
        return {
          startedAt,
          cardIds: start.cardIds,
          ...(start.stopReason !== undefined && { stopReason: start.stopReason }),
          result: result ?? (running ? 'running' : 'interrupted'),
          spend: startSpend(
            result === undefined && running ? [] : stepsWithinStart(start, getSteps),
          ),
        }
      }),
    lastSkip: lastSkip ?? null,
    ...(error !== undefined && { error }),
  }
}

const againstLimit = (spent: string, limit: number | undefined, unit = '') =>
  limit === undefined ? spent : `${spent} / ${limit}${unit}`

const formatTokens = ({ value, incomplete }: Spend['tokens']) =>
  value === null ? 'unknown' : `${value}${incomplete ? ' (incomplete)' : ''}`

const startDetails = (start: StartStatus | undefined, emptyResult: string) => [
  start?.startedAt ?? '—',
  start?.result ?? emptyResult,
  start?.cardIds.join(', ') || '—',
  start?.stopReason ?? '—',
]

function startCells(
  start: StartStatus | undefined,
  limits: Limits,
  emptyResult = 'never',
): string[] {
  let timeText = '—'
  let tokenText = '—'
  if (start !== undefined) {
    const { durationMs, tokens } = start.spend
    timeText = durationMs === null ? 'unknown' : `${durationMs} ms`
    tokenText = formatTokens(tokens)
  }
  return [
    ...startDetails(start, emptyResult),
    againstLimit(timeText, limits?.['duration-minutes'], ' min'),
    againstLimit(tokenText, limits?.['token-budget']),
  ]
}

const interval = (minutes: number | undefined) => (minutes === undefined ? '—' : `${minutes} min`)

function lineRows(line: LineStatus): string[][] {
  const { name, startRule, cron, timezone, nextDue, starts, activeRun, lastSkip, limits, error } =
    line
  const fixedCells = [
    name,
    startRule,
    cron ?? '—',
    timezone ?? '—',
    nextDue ?? '—',
    String(activeRun?.pid ?? '—'),
    lastSkip === null ? '—' : `${lastSkip.at} ${lastSkip.reason}`,
    String(limits?.parallel ?? '—'),
    interval(limits?.['frequency-minutes']),
  ]
  const [latest, ...earlier] = starts
  const blank = fixedCells.map(() => '')
  return [
    [...fixedCells, ...startCells(latest, limits, error)],
    ...earlier.map(start => [...blank, ...startCells(start, limits)]),
  ]
}

function printStatusTable(lines: readonly LineStatus[]): void {
  const headers = [
    'Line',
    'Start rule',
    'Cron',
    'Timezone',
    'Next due',
    'Active PID',
    'Last skip',
    'Parallel limit',
    'Min. interval',
    'Started at',
    'Result',
    'Cards',
    'Stop reason',
    'Time spent / limit',
    'Tokens spent / limit',
  ]
  const rows = [headers, ...lines.flatMap(lineRows)]
  const widths = headers.map((_, index) =>
    rows.reduce((width, row) => Math.max(width, row[index]!.length), 0),
  )
  for (const row of rows) {
    console.log(
      row
        .map((cell, index) => cell.padEnd(widths[index]!))
        .join('  ')
        .trimEnd(),
    )
  }
}

function readTimerStatus(main: string): TimerStatus {
  try {
    const timer = installedTimer(main)
    return { installed: timer !== undefined, interval: timer?.interval ?? null }
  } catch (error) {
    return {
      installed: null,
      interval: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function timerText(timer: TimerStatus): string {
  if (timer.installed === null) return `unknown (${timer.error})`
  if (!timer.installed) return 'not installed'
  return timer.interval === null
    ? 'installed (interval unknown)'
    : `installed (every ${timer.interval} min)`
}

export function showFactoryStatus(
  fs: FileSystemService,
  { main, file, workingArea }: Pick<FactoryLineLocation, 'file' | 'workingArea'> & { main: string },
  lines: Readonly<Record<string, ResolvedFactoryLine>>,
  { starts, json }: { starts: number; json: boolean },
): number {
  const now = Date.now()
  let ledgerSteps: LedgerSteps | undefined
  const getSteps = () => (ledgerSteps ??= readSpendSteps(fs, join(workingArea, 'telemetry')))
  const result = {
    timer: readTimerStatus(main),
    lines: Object.entries(lines).map(([line, definition]) =>
      lineStatus(fs, { file, workingArea, line }, definition, { now, count: starts, getSteps }),
    ),
  }
  if (json) console.log(JSON.stringify(result, null, 2))
  else {
    printStatusTable(result.lines)
    console.log(`Timer: ${timerText(result.timer)}`)
  }
  return 0
}
