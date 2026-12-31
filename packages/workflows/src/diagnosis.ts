import { RunLimitStop } from './engine/limits'
import type { RunHost } from './engine/types'

export interface ProcessDiagnostics {
  readonly exitCode: number | null
  readonly signal: string | null
  readonly elapsedMs: number
  readonly stderrTail: readonly string[]
}

export interface Diagnosis extends ProcessDiagnostics {
  readonly kind: 'timeout' | 'idle' | 'crash' | 'no-result' | 'invalid-result'
  readonly detail: string
  /** Configured limit of the watchdog that stopped this attempt. */
  readonly timeoutSeconds?: number
}

export interface FaultAttempt extends Diagnosis {
  readonly factorySpendId?: string | undefined
  readonly origin?:
    | {
        readonly host: RunHost
        readonly engine?: string | undefined
        readonly model?: string | undefined
        readonly effort?: string | undefined
      }
    | undefined
  readonly attempt: number
  readonly round?: number
}

export interface StepFaults {
  readonly step: string
  readonly attempts: readonly FaultAttempt[]
}

export const ENGINE_CREDITS_EXHAUSTED = 'engine-credits-exhausted'
export const LOOP_CONDITION_FAULT = 'loop-condition-fault'
export const AGENT_HOST_WRITES_UNVERIFIED = 'agent-host-writes-unverified'

/** Stop at the current boundary, leaving the unfinished step available for resume. */
export class QuotaParkedError extends Error {
  constructor(
    readonly resetAt: number,
    capMinutes: number,
  ) {
    const time = new Date(resetAt).toTimeString().slice(0, 5)
    super(`rate limit resets at ${time}, beyond the ${capMinutes} min wait cap`)
  }
}

/** A run stop must reach the owner before any adapter translates it to a failure. */
export function rethrowRunPause(error: unknown) {
  if (error instanceof QuotaParkedError || error instanceof RunLimitStop) throw error
}

export function isCreditExhausted(fault: Diagnosis): boolean {
  return (
    fault.kind === 'crash' &&
    /^terminal event: Your workspace is out of credits\. Add credits to continue\./i.test(
      fault.detail,
    )
  )
}
