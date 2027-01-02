import { Button, StatusBadge } from '@pair/brand'
import { useState } from 'react'
import { loadLog, type Attempt, type RunScope, type StepLog, type TokenEntry } from './fleet'

const muted = 'text-[var(--pair-text-muted)]'

export function duration(ms: number) {
  if (ms >= 60_000) return `${Number((ms / 60_000).toFixed(1))} min`
  return ms < 1000 ? `${ms} ms` : `${ms / 1000} s`
}

function missingHandoff({ state, summary, reason }: Attempt) {
  return state !== 'running' && state !== 'pending' && !summary && !reason
}

function TokenBadge({ label, entry }: { label: string; entry: TokenEntry }) {
  return (
    <span className='rounded-md bg-[var(--pair-dashboard-canvas)] px-2 py-1'>
      {label} {entry.value !== null && <strong>{entry.value} </strong>}
      <span className={muted}>{entry.source}</span>
    </span>
  )
}

interface Execution {
  run: RunScope
  step: string
  attempt: Attempt
}

function Log({ run, step, attempt }: Execution) {
  const [log, setLog] = useState<StepLog>()
  const [loading, setLoading] = useState(false)
  async function toggle() {
    if (log) return setLog(undefined)
    setLoading(true)
    try {
      setLog(await loadLog(run, step, attempt))
    } catch {
      setLog({ status: 'unavailable', reason: 'Hub request failed' })
    } finally {
      setLoading(false)
    }
  }
  const unavailable = log?.status === 'unavailable'
  return (
    <div aria-live='polite' className='flex flex-wrap items-center gap-2 text-xs'>
      <Button
        variant='ghost'
        className='!px-2 !py-1'
        onClick={toggle}
        disabled={loading || unavailable}>
        {loading ? 'Loading log…' : log && !unavailable ? 'Hide log' : 'View log'}
      </Button>
      {log &&
        (unavailable ? (
          <span className={muted}>{log.reason.replaceAll('-', ' ')}</span>
        ) : (
          <>
            <span className={muted}>
              {log.status === 'partial' ? 'Partial log' : 'Captured'} · {log.acquiredAt}
            </span>
            <pre className='max-h-72 w-full overflow-auto whitespace-pre-wrap rounded-lg bg-pair-bg-dark p-3 text-pair-text-dark'>
              {log.text}
            </pre>
          </>
        ))}
    </div>
  )
}

export function StepDetail({
  run,
  step,
  attempt,
  max,
}: Omit<Execution, 'run'> & { run: RunScope | undefined; max: number | undefined }) {
  const { round, state, findingCounts, durationMs, tokens, summary, reason } = attempt
  return (
    <li className='mr-4 mb-3 space-y-2 border-l-2 border-[var(--pair-dashboard-border)] px-3 py-1'>
      <div className='flex flex-wrap items-center gap-2'>
        <strong>
          {round !== undefined && `Round ${round}${max ? ' / ' + max : ''} · `}
          Attempt {attempt.attempt}
        </strong>
        <StatusBadge state={state} />
        <span className={muted}>
          {durationMs === undefined ? 'Timing unavailable' : duration(durationMs)}
        </span>
      </div>
      {findingCounts && (
        <p className={muted}>
          {findingCounts.open} open · {findingCounts.resolved} resolved · {findingCounts.new} new
        </p>
      )}
      {reason && <p>{reason}</p>}
      {missingHandoff(attempt) && <p className={muted}>Handoff not reported.</p>}
      {summary && (
        <p>
          <strong>Handoff</strong> {summary}
        </p>
      )}
      {tokens ? (
        <div className='flex flex-wrap gap-2 text-xs'>
          <TokenBadge label='Fresh input' entry={tokens.read} />
          <TokenBadge label='Cache' entry={tokens.cached} />
          <TokenBadge label='Output' entry={tokens.written} />
        </div>
      ) : (
        <p className={muted}>Tokens unknown</p>
      )}
      {run && <Log run={run} step={step} attempt={attempt} />}
    </li>
  )
}
