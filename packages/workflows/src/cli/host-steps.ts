import { rethrowRunPause } from '../diagnosis'
import { start, type RunDirectory, type StartOptions, type StepLaunch } from '../engine'
import { frozenWorkflow, readState } from '../engine/store'
import { readGateRegistry, readGateTargets, type StepResult } from '../kinds'
import { isAbsolute, resolve } from 'node:path'
import type { ScriptRun } from '../host/script'
import type { HostProcess } from '../worktree/host-process'
import { approvalPlatform, approvalRunner } from './workflow-approval'
import { stepFacts, type HostOperation } from './workflow-facts'
import { gateTimeoutFallback, hostGateRunners } from './workflow-kinds'
import { workflowLabels } from './workflow-labels'
import { workflowMerge } from './workflow-merge'

const SCRIPT_TIMEOUT_SECONDS = 600

/** Resolve the host's gate fallback for new runs and older runs with no saved value. */
export function startHostedRun(
  run: RunDirectory,
  source: Parameters<typeof start>[1],
  options: StartOptions,
) {
  return start(run, source, { ...options, gateTimeoutFallback: gateTimeoutFallback() })
}

/** Runs a step's script in the card worktree with its stdin, bounded by its timeout. */
const scriptRunner =
  (runProcess: HostProcess, worktree: string) =>
  async (step: StepLaunch, input: string): Promise<ScriptRun> => {
    const { file = '', args = [], timeout = SCRIPT_TIMEOUT_SECONDS } = step.script ?? {}
    const started = Date.now()
    const ran = await runProcess(
      isAbsolute(file) ? file : resolve(worktree, file),
      args,
      worktree,
      {
        timeout: timeout * 1000,
        input,
      },
    )
    return {
      exitCode: ran.status,
      stdout: ran.stdout,
      stderr: ran.stderr + (ran.error && !ran.timedOut ? ran.error.message : ''),
      timedOut: ran.timedOut === true,
      elapsedMs: Date.now() - started,
    }
  }

export function hostSteps(input: {
  run: RunDirectory
  main: string
  worktree: string
  adoption: string
  operation: HostOperation
  process: HostProcess
  reply?: Parameters<typeof approvalRunner>[2]
  channel?: 'session'
  onPark?: Parameters<typeof approvalRunner>[3]
}) {
  const { run, main, worktree, adoption, operation, reply, channel, onPark } = input
  const runProcess = input.process
  const registry = readGateRegistry(adoption)
  const targets = readGateTargets(adoption)
  const { performHostKind, runStepGates } = hostGateRunners(
    runProcess,
    readState(run)?.gateTimeoutFallback,
  )
  const gate = performHostKind(registry, worktree, targets, step => stepFacts(operation, step))
  const call = (action: string, card: string, data?: unknown) => operation({ action, card, data })
  const approve = approvalRunner(run, approvalPlatform(call, channel), reply, onPark)
  const labels = workflowLabels(call)
  return {
    async perform(step: StepLaunch): Promise<StepResult> {
      if (step.kind !== 'approval' && step.kind !== 'merge' && step.kind !== 'labels')
        return gate(step)
      try {
        return await (step.kind === 'approval'
          ? approve(step)
          : step.kind === 'labels'
            ? labels(step)
            : workflowMerge(call, main, { workflow: frozenWorkflow(run) })(step))
      } catch (error) {
        rethrowRunPause(error)
        return {
          status: 'failed',
          summary: `The host could not complete ${step.kind}`,
          reason: error instanceof Error ? error.message : String(error),
        }
      }
    },
    runGates: runStepGates(registry, worktree, targets),
    runScript: scriptRunner(runProcess, worktree),
  }
}
