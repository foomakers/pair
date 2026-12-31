import type { FileSystemService } from '@pair/content-ops'
import {
  readFactoryRecord,
  type FactorySkip,
  type FactoryStartResult,
  type ResolvedFactoryLine,
} from '@pair/workflows'
import { readFactoryLineLock, scheduleFactoryLine, type FactoryLineLocation } from './tick'

type StartStatus = { startedAt: string; result: FactoryStartResult | 'running' }

type LineStatus = {
  name: string
  startRule: ResolvedFactoryLine['on']
  cron: string | null
  timezone: string | null
  nextDue: string | null
  activeRun: { pid: number } | null
  starts: StartStatus[]
  lastSkip: FactorySkip | null
  error?: string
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
  { now, count }: { now: number; count: number },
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
    starts: starts
      .slice(-count)
      .reverse()
      .map(({ startedAt, result }, index) => {
        // A new lock can be visible before its start is appended.
        const running =
          index === 0 &&
          holder !== undefined &&
          (!Number.isFinite(acquiredAt) || Date.parse(startedAt) >= acquiredAt)
        return { startedAt, result: result ?? (running ? 'running' : 'interrupted') }
      }),
    lastSkip: lastSkip ?? null,
    ...(error !== undefined && { error }),
  }
}

function printStatusTable(lines: readonly LineStatus[]): void {
  const headers = [
    'Line',
    'Start rule',
    'Cron',
    'Timezone',
    'Next due',
    'Started at',
    'Result',
    'Active PID',
    'Last skip',
  ]
  const rows = [
    headers,
    ...lines.flatMap(
      ({ name, startRule, cron, timezone, nextDue, starts, activeRun, lastSkip, error }) => {
        const [latest = { startedAt: '—', result: error ?? 'never' }, ...earlier] = starts
        return [
          [
            name,
            startRule,
            cron ?? '—',
            timezone ?? '—',
            nextDue ?? '—',
            latest.startedAt,
            latest.result,
            activeRun === null ? '—' : String(activeRun.pid),
            lastSkip === null ? '—' : `${lastSkip.at} ${lastSkip.reason}`,
          ],
          ...earlier.map(start => ['', '', '', '', '', start.startedAt, start.result, '', '']),
        ]
      },
    ),
  ]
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

export function showFactoryStatus(
  fs: FileSystemService,
  at: Pick<FactoryLineLocation, 'file' | 'workingArea'>,
  lines: Readonly<Record<string, ResolvedFactoryLine>>,
  { starts, json }: { starts: number; json: boolean },
): number {
  const now = Date.now()
  const result = {
    lines: Object.entries(lines).map(([line, definition]) =>
      lineStatus(fs, { ...at, line }, definition, { now, count: starts }),
    ),
  }
  if (json) console.log(JSON.stringify(result, null, 2))
  else printStatusTable(result.lines)
  return 0
}
