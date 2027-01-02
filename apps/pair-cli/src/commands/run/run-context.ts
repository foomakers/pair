import { DEFAULT_BACKOFF, type BackoffPolicy } from '@pair/workflows'
import { resolve } from 'path'
import type { FileSystemService } from '@pair/content-ops'
import {
  limitReached,
  RunLimitStop,
  tokenTotal,
  type LimitReason,
  type TokenSum,
  type Tokens,
} from '@pair/workflows'
import { loadConfigWithOverrides, readEngineDeclaration, readRunDeclaration } from '#config'
import { resolveWorkingPathOverride, type Config } from '#registry'
import type { RunCommandConfig } from './parser'
import type { ResolvedEngine } from './resolve-engine'
import { ENGINE_IDS, isEngineId, type EngineDefinition, type EngineId } from './engines'
import { resolveAutonomy, type AutonomyDecision } from './autonomy'
import { createProjectTrustProbe } from './trust-probe'
import type { LockAcquirer } from './card-lock'

export interface RunHandlerDependencies {
  /** US-652: the collaborators of `pair run <workflow>` (default: the real agent, tracker and worktree). */
  workflow?: import('./workflow-host').WorkflowHostDependencies
  /** The per-card concurrency guard. Injected so a test never touches a real working area. */
  acquireLock?: LockAcquirer
}

export interface RunLimitController {
  readonly signal: AbortSignal
  stopReason(): LimitReason | undefined
  check(): LimitReason | undefined
  remaining(): number
  finish(): RunUsage
  meter(label: string): (tokens: Tokens) => void
}

export interface RunUsage {
  elapsedMs: number
  windowMs: number | undefined
  tokenBudget: number | undefined
  tokens: TokenSum
}

/** One start, one clock and one token counter, including nested and concurrent cards. */
export function runLimits(
  options: NonNullable<RunCommandConfig['limits']>,
  now = Date.now,
): RunLimitController {
  const { stopAtMs, maxDurationMs, tokenBudget, stopGraceMs } = options
  const started = now()
  const deadlineMs = Math.min(stopAtMs ?? Infinity, started + (maxDurationMs ?? Infinity))
  const bounds = { deadlineMs, ...(tokenBudget !== undefined && { tokenBudget }) }
  const interrupt = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const tokens = runTokens(check)
  let summary: RunUsage | undefined
  let reason: LimitReason | undefined
  function check() {
    if (reason) return reason
    const at = now()
    reason = limitReached(at, tokens.spent(), bounds)
    if (reason && stopGraceMs !== undefined) {
      clearTimeout(timer)
      const delay = (reason === 'window-end' ? deadlineMs : at) + stopGraceMs - at
      const stop = new RunLimitStop(reason)
      if (delay <= 0) interrupt.abort(stop)
      else timer = setTimeout(() => interrupt.abort(stop), delay)
    }
    return reason
  }
  const remaining = () => Math.max(0, deadlineMs - now())
  function arm() {
    if (!check()) timer = setTimeout(arm, Math.min(remaining(), 2_147_483_647))
  }
  if (Number.isFinite(deadlineMs) && stopGraceMs !== undefined) arm()
  return {
    check,
    remaining,
    signal: interrupt.signal,
    stopReason: () => reason,
    meter: tokens.meter,
    finish() {
      clearTimeout(timer)
      if (summary) return summary
      summary = {
        elapsedMs: Math.max(0, now() - started),
        windowMs: Number.isFinite(deadlineMs) ? Math.max(0, deadlineMs - started) : undefined,
        tokenBudget,
        tokens: tokens.total(),
      }
      return summary
    },
  }
}

function runTokens(check: () => void) {
  let spent = 0
  let known = false
  let estimated = false
  const missing = new Map<symbol, string>()
  return {
    spent: () => spent,
    total(): TokenSum {
      const unmeasured = !known && missing.size > 0
      return {
        value: unmeasured ? null : spent,
        source: unmeasured ? 'unknown' : estimated ? 'estimated' : 'measured',
        ...(missing.size && { unknown: [...missing.values()] }),
      }
    },
    // Engine events report cumulative usage within one launch. Charge only the change.
    meter(label: string) {
      // An interrupted agent may never report usage or a final message.
      const launch = Symbol(label)
      missing.set(launch, `${label} (read, cached, written)`)
      let prior = 0
      return (tokens: Tokens) => {
        const total = tokenTotal(tokens)
        if (total.unknown) missing.set(launch, `${label} (${total.unknown.join(', ')})`)
        else missing.delete(launch)
        if (total.value === null) return
        known = true
        estimated ||= total.source === 'estimated'
        spent += total.value - prior
        prior = total.value
        check()
      }
    },
  }
}

export function projectWorkingArea(
  fs: FileSystemService,
  configRoot: string,
  main: string,
  config: Config,
) {
  const project =
    main === configRoot ? config : loadConfigWithOverrides(fs, { projectRoot: main }).config
  return resolve(main, resolveWorkingPathOverride(project))
}

/** `engine.bin` from `pair.config.json`: where THIS machine keeps each executable, when it must say. */
export function declaredEngineBin(config: Config): Readonly<Record<string, string>> | undefined {
  const bin = readEngineDeclaration(config, ENGINE_IDS).bin
  const run = readRunDeclaration(config, ENGINE_IDS)
  if (run.errors.length)
    throw new Error(`pair.config.json is invalid:\n  - ${run.errors.join('\n  - ')}`)
  return Object.fromEntries(Object.entries(bin ?? {}).filter(([id]) => !run.agents?.[id]?.command))
}

/** `engine.model`: the model this project pins for each engine, run-wide (per-stage is #488's). */
export function declaredEngineModel(config: Config, id: string): string | undefined {
  const run = readRunDeclaration(config, ENGINE_IDS)
  if (run.errors.length)
    throw new Error(`pair.config.json is invalid:\n  - ${run.errors.join('\n  - ')}`)
  return (
    run.agents?.[id]?.model ??
    run.defaults?.model ??
    readEngineDeclaration(config, ENGINE_IDS).model?.[id]
  )
}

export function declaredRunIdleTimeout(config: Config, id: string): number | undefined {
  const run = readRunDeclaration(config, ENGINE_IDS)
  if (run.errors.length)
    throw new Error(`pair.config.json is invalid:\n  - ${run.errors.join('\n  - ')}`)
  return (
    run.agents?.[id]?.idleTimeout ??
    run.defaults?.idleTimeout ??
    readEngineDeclaration(config, ENGINE_IDS).idleTimeout
  )
}

/** Apply a configured runner as executable and literal argv before engine flags. */
export function withRunAgentRunner(resolved: ResolvedEngine, config: Config): ResolvedEngine {
  const run = readRunDeclaration(config, ENGINE_IDS)
  if (run.errors.length)
    throw new Error(`pair.config.json is invalid:\n  - ${run.errors.join('\n  - ')}`)
  const agent = run.agents?.[resolved.engine.id]
  if (!agent?.command && !agent?.args?.length) return resolved
  const engine = {
    ...resolved.engine,
    command: agent.command ?? resolved.engine.command,
    runnerArgs: agent.args ?? [],
  }
  const commandLine = [engine.command, ...engine.runnerArgs, ...engine.headlessArgs].join(' ')
  return { ...resolved, engine, commandLine }
}

export function declaredEngineBlock(config: Config) {
  const outcome = readEngineDeclaration(config, ENGINE_IDS)
  if (outcome.errors.length > 0)
    throw new Error(`pair.config.json is invalid:\n  - ${outcome.errors.join('\n  - ')}`)
  return outcome
}

/**
 * The engine the project's own `pair.config.json` declares, if any.
 *
 * A malformed block THROWS rather than degrading to the default: an operator whose typo was
 * silently ignored would have no way to tell a working configuration from a broken one.
 */
export function declaredEngine(config: Config): EngineId | undefined {
  const run = readRunDeclaration(config, ENGINE_IDS)
  if (run.errors.length)
    throw new Error(`pair.config.json is invalid:\n  - ${run.errors.join('\n  - ')}`)
  const outcome = declaredEngineBlock(config)
  return isEngineId(run.defaults?.engine)
    ? run.defaults.engine
    : isEngineId(outcome.engine)
      ? outcome.engine
      : undefined
}

/** #918: the project's retry delays (`engine.backoff`, seconds) over the defaults. */
export function declaredBackoff(config: Config): BackoffPolicy {
  const { backoff = {}, errors } = readEngineDeclaration(config, ENGINE_IDS)
  if (errors.length > 0)
    throw new Error(`pair.config.json is invalid:\n  - ${errors.join('\n  - ')}`)
  const { base, factor, cap, jitter } = backoff
  return {
    ...DEFAULT_BACKOFF,
    ...(base !== undefined && { baseMs: base * 1000 }),
    ...(factor !== undefined && { factor }),
    ...(cap !== undefined && { capMs: cap * 1000 }),
    ...(jitter !== undefined && { jitter }),
  }
}

/** The autonomy/trust posture for one resolved engine — shared by every entry that spawns one. */
export function resolveAutonomyFor(
  engine: EngineDefinition,
  config: RunCommandConfig,
  cwd: string,
  fs: FileSystemService,
): AutonomyDecision {
  return resolveAutonomy({
    engine,
    autonomous: config.autonomous,
    approveProjectTrust: config.approveProjectTrust,
    cwd,
    isProjectTrusted: createProjectTrustProbe(fs),
  })
}
