import type { Diagnosis } from '../diagnosis'
import type { StepLaunch } from '../engine'
import { checkResult, stepKind, type StepResult } from '../kinds'

/** What the host observed running a step's script. */
export interface ScriptRun {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  readonly elapsedMs: number
}

/** The JSON a script reads on stdin: the standard step context and the declared inputs. */
export const scriptStdin = (step: StepLaunch): string =>
  JSON.stringify({
    context: { step: step.id, kind: step.kind, attempt: step.attempt, card: step.inputs['card'] },
    inputs: step.inputs,
  })

const FAULT_KIND = {
  'script-failed': 'crash',
  timeout: 'timeout',
  'invalid-result': 'invalid-result',
} as const

type Failure = { result: StepResult; fault: Diagnosis }

const failure = (
  step: StepLaunch,
  ran: ScriptRun,
  reason: keyof typeof FAULT_KIND,
  detail: string,
): Failure => ({
  result: {
    status: 'failed',
    reason,
    summary: `${step.script?.file ?? 'script'}: ${reason}`,
    detail,
  },
  fault: {
    kind: FAULT_KIND[reason],
    detail,
    exitCode: ran.exitCode,
    signal: null,
    elapsedMs: ran.elapsedMs,
    stderrTail: ran.stderr.split('\n').filter(Boolean).slice(-10),
  },
})

/** The JSON object a script printed, or why it is not one. */
function printed(stdout: string): { value: object } | { problem: string } {
  try {
    const value: unknown = JSON.parse(stdout)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { value }
      : { problem: 'stdout: not a JSON object' }
  } catch (error) {
    return { problem: `stdout: ${(error as Error).message}` }
  }
}

/** The step result of a script run: its stdout as outputs, or the failure with its reason and detail. */
export function scriptOutcome(
  step: StepLaunch,
  ran: ScriptRun,
): { result: StepResult; fault?: Diagnosis } {
  if (ran.timedOut) return failure(step, ran, 'timeout', `timed out after ${ran.elapsedMs}ms`)
  if (ran.exitCode !== 0)
    return failure(step, ran, 'script-failed', `exit code ${String(ran.exitCode)}`)
  const output = printed(ran.stdout)
  if ('problem' in output) return failure(step, ran, 'invalid-result', output.problem)
  const checked = checkResult(stepKind(step.kind, step.contract), {
    ...output.value,
    status: 'ok',
    summary: `${step.script?.file ?? 'script'} ran`,
  })
  return checked.valid
    ? { result: checked.result }
    : failure(step, ran, 'invalid-result', checked.result.detail ?? '')
}
