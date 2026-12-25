import { runChecks, runGate, type FactReader } from '../checks'
import type { GateTimeoutFallback } from '../engine/types'
import type { StepLaunch } from '../engine'
import type { Step } from '../grammar'
import type { StepResult } from '../kinds'
import type { HostProcess } from '../worktree/host-process'

/** A deterministic step that needs an unavailable platform adapter. */
const UNWIRED = (what: string): StepResult => ({
  status: 'failed',
  reason: 'no-platform-adapter',
  summary: `${what} needs a platform adapter this host does not have yet; nothing was assumed`,
})

/** Fallback for one gate command, captured when a host starts a run. */
export function gateTimeoutFallback(): GateTimeoutFallback {
  const ms = Number(process.env['PAIR_GATE_TIMEOUT_MS'])
  return Number.isFinite(ms) && ms > 0
    ? { ms, source: 'PAIR_GATE_TIMEOUT_MS' }
    : { ms: 10 * 60_000, source: 'default' }
}

export function gateCommandTimeout(
  step: Pick<Step, 'kind' | 'with'> | undefined,
  fallback = gateTimeoutFallback(),
) {
  const minutes = step?.kind === 'gate' ? step.with?.['command-timeout-minutes'] : undefined
  return typeof minutes === 'number'
    ? { ms: minutes * 60_000, source: 'with.command-timeout-minutes' as const }
    : fallback
}

/** Runs one gate command in the card worktree, bounded. */
const gateRunner =
  (
    runHostProcess: HostProcess,
    worktree: string,
    { ms, source }: ReturnType<typeof gateCommandTimeout>,
  ) =>
  async (command: string) => {
    const r = await runHostProcess('sh', ['-c', command], worktree, { timeout: ms })
    const error = r.timedOut
      ? `Gate command timed out after ${ms} ms. Set ${source === 'default' ? 'PAIR_GATE_TIMEOUT_MS' : source} to change the limit.`
      : r.error?.message
    return {
      code: r.timedOut || r.status === null ? 1 : r.status,
      output: [`${r.stdout}${r.stderr}`.trim(), error].filter(Boolean).join('\n'),
    }
  }

/** The gates of a step that ended `ok`: `undefined` when all pass, else the failed result. */
type GateFiles = {
  registry: Readonly<Record<string, string>>
  worktree: string
  targets: Readonly<Record<string, readonly string[]>>
}

function runStepGates(
  run: HostProcess,
  { registry, worktree, targets }: GateFiles,
  fallback: GateTimeoutFallback,
) {
  return async (entries: readonly string[], step?: StepLaunch): Promise<StepResult | undefined> => {
    const result = await runGate(
      { gates: entries },
      { registry, targets, run: gateRunner(run, worktree, gateCommandTimeout(step, fallback)) },
    )
    return result.status === 'ok' ? undefined : result
  }
}

export async function worktreeMismatch(
  runHostProcess: HostProcess,
  worktree: string,
  reviewedHead: string,
): Promise<StepResult | undefined> {
  const head = await runHostProcess('git', ['rev-parse', '--verify', 'HEAD'], worktree)
  if (head.status === 0 && head.stdout.trim() === reviewedHead) {
    const tree = await runHostProcess(
      'git',
      ['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'],
      worktree,
    )
    if (tree.status === 0 && tree.stdout === '') return undefined
  }
  return {
    status: 'failed',
    reason: 'gate-worktree-mismatch',
    summary: `Local gates require a clean worktree at the reviewed commit ${reviewedHead}`,
  }
}

function reviewedGateHead(step: StepLaunch): string | undefined {
  const head = step.inputs['reviewedHead']
  const checks = step.with['checks']
  return typeof head === 'string' && Array.isArray(checks) && checks.includes('head-unchanged')
    ? head
    : undefined
}

async function runBoundGate(
  run: () => Promise<StepResult>,
  head: string,
  worktree: (() => Promise<StepResult | undefined>) | undefined,
  facts: FactReader | undefined,
): Promise<StepResult> {
  if (worktree !== undefined) {
    if (facts === undefined) return { ...UNWIRED('the head-unchanged check'), status: 'blocked' }
    const current = await runChecks(['head-unchanged'], facts)
    if (current.status !== 'ok') return current
    const mismatch = await worktree()
    if (mismatch !== undefined) return mismatch
  }
  const result = await run()
  if (result.status !== 'ok') return result
  const mismatch = worktree === undefined ? undefined : await worktree()
  return mismatch ?? { ...result, gatedHead: head }
}

/** The gate kind runs registry commands in the card worktree and reads platform facts. */
function performHostKind(
  process: HostProcess,
  { registry, worktree, targets }: GateFiles,
  fallback: GateTimeoutFallback,
  factsFor?: (step: StepLaunch) => FactReader,
) {
  return async (step: StepLaunch): Promise<StepResult> => {
    if (step.kind !== 'gate') return UNWIRED(`a ${step.kind} step`)
    const facts = factsFor?.(step)
    const run = () =>
      runGate(step.with, {
        registry,
        targets,
        run: gateRunner(process, worktree, gateCommandTimeout(step, fallback)),
        ...(facts === undefined ? {} : { facts }),
      })
    const head = reviewedGateHead(step)
    if (head === undefined) return run()
    const entries = step.with['gates']
    const local = Array.isArray(entries) && entries.length > 0
    return runBoundGate(
      run,
      head,
      local ? () => worktreeMismatch(process, worktree, head) : undefined,
      facts,
    )
  }
}

export function hostGateRunners(run: HostProcess, fallback = gateTimeoutFallback()) {
  return {
    GATE_TIMEOUT_MS: fallback.ms,
    gateRunner: (worktree: string, timeout = fallback.ms) =>
      gateRunner(run, worktree, { ...fallback, ms: timeout }),
    runStepGates: (
      registry: GateFiles['registry'],
      worktree: string,
      targets: GateFiles['targets'] = {},
      timeout = fallback.ms,
    ) => runStepGates(run, { registry, worktree, targets }, { ...fallback, ms: timeout }),
    performHostKind: (
      registry: GateFiles['registry'],
      worktree: string,
      targets: GateFiles['targets'] = {},
      factsFor?: (step: StepLaunch) => FactReader,
    ) => performHostKind(run, { registry, worktree, targets }, fallback, factsFor),
  }
}
