import { format } from 'util'
import { plainConsole, plainNote } from './plain-console'
import { resolve } from 'path'
import type { FileSystemService } from '@pair/content-ops'
import chalk from 'chalk'
import { type RunCommandConfig } from './parser'
import { assertEngineAvailable, describeEngineResolution, resolveEngine } from './resolve-engine'
import { createExecutableProbe } from './path-probe'
import {
  describeSkillResolution,
  resolveInvocation,
  type ResolvedInvocation,
} from './resolve-skill'
import { createPerimeter, describePerimeter, type Perimeter } from './perimeter'
import { describeMergePosture, describeParallelism } from './automation-policy'
import { describeApprovalPosture, filterDeliveryFor, selectionDeliveredBy } from './invocation'
import { describeDispatch, type DispatchDecision } from './dispatch'
import { driveRun } from './skill-driver'
import { whileInterruptible } from './interrupt'
import { handleMappedWorkflow, handleWorkflowBatch } from './workflow-batch'
import { handleWorkflowRun } from './workflow-host'
import {
  declaredEngine,
  idleTimeoutForEngine,
  resolveAutonomyFor,
  resolveContext,
  withRunAgentRunner,
  type ResolvedRun,
  type RunContext,
  type RunHandlerDependencies,
} from './run-context'

/**
 * `pair-cli run` — loop mode (US-451) and tag-driven dispatch (US-217). A `--card` the dispatcher
 * skips is handed to the DoR fallback (`card-entry.ts`), which owns US-487's routing and reaches the
 * delivery-cycle coordinator (`cycle-entry.ts`); this module never decides a card's readiness.
 */

export type {
  IterationRunner,
  CardReadinessProbe,
  DriveCycleInput,
  DriveCycleResult,
  CycleDriver,
  RunHandlerDependencies,
} from './run-context'
export { isDorFallbackReason, ineligibleOverrideApplied, type DorFallbackGate } from './card-entry'

/**
 * The run's scope root — the DISPATCHED CARD whenever there is one, and nothing displaces it.
 *
 * Carried as a VALUE and rendered downstream under the routed workflow's own parameter name —
 * borrowed, never invented (D18): `--root` for `pair-loop`, `--story` for
 * `pair-process-refine-story`. `A dispatched card IS the run's scope` (ADR-024 item 7), so the
 * parser refuses `--root` alongside `--card` and the two are never both set here. The card is
 * still read FIRST, because this ordering is what makes the wrong outcome unreachable for a caller
 * that builds a config without going through the parser: an agent driven over a subtree nobody
 * locked, while the audit trail, the exclusive lock and the on-issue `DISPATCH-RECORD:` all name
 * the card that WAS dispatched.
 */
function scopeRoot(config: RunCommandConfig, dispatch?: DispatchDecision): string | undefined {
  return dispatch?.card ?? config.scope.root
}

/**
 * US-521 (r0-3): `## Autonomy` selection keys are borrowed exactly like `## Eligibility` — argument >
 * adoption per key, from the ONE shared resolution; a key the skill cannot carry is never invented.
 */
function perimeterFor(input: {
  config: RunCommandConfig
  context: RunContext
  cwd: string
  invocation: ResolvedInvocation
}): Perimeter {
  const { config, context, cwd, invocation } = input
  const selection = perimeterSelection(config, context, invocation)
  return createPerimeter({
    ...selection,
    filter: config.scope.filter,
    cwd,
    cwdDeclared: config.cwd !== undefined,
    invocationKind: invocation.kind,
    filterDelivery: filterDeliveryFor(invocation),
  })
}

function perimeterSelection(
  config: RunCommandConfig,
  context: RunContext,
  invocation: ResolvedInvocation,
) {
  const selectionDelivered = selectionDeliveredBy(invocation)
  return {
    root: scopeRoot(config, context.dispatch),
    assignee: config.scope.assignee,
    status: config.scope.status,
    selectionDelivered,
  }
}

/**
 * Everything is resolved BEFORE anything is spawned, and every resolution is printed: engine and
 * the level it came from (AC1), skill and any fallback (AC2), the perimeter (AC5), the autonomy
 * and trust posture (AC6), the borrowed policy and the declared parallelism limit (AC8/AC9).
 *
 * A refusal — no perimeter, an untrusted project, an engine with no confirmations and no
 * `--autonomous`, a malformed policy — happens here, so no iteration ever starts outside them.
 */
function resolveRun(
  config: RunCommandConfig,
  context: RunContext,
  cwd: string,
  fs: FileSystemService,
): ResolvedRun {
  const invocation = resolveInvocation(config.invocation, context.probe)
  const engine = withRunAgentRunner(
    resolveEngine({ flag: config.engine, declared: declaredEngine(context.config) }),
    context.config,
  )
  return {
    engine,
    invocation,
    perimeter: perimeterFor({ config, context, cwd, invocation }),
    policy: context.policy,
    autonomy: resolveAutonomyFor(engine.engine, config, cwd, fs),
    auditPath: context.auditPath,
    idleTimeout: idleTimeoutForEngine(context, config, engine.engine.id),
  }
}

function report(resolved: ResolvedRun, policyWarnings: readonly string[]): void {
  console.log(chalk.bold('pair-cli run'))
  if (resolved.dispatch) console.log(`  ${describeDispatch(resolved.dispatch)}`)
  console.log(`  ${describeEngineResolution(resolved.engine)}`)
  if (resolved.profile) {
    for (const line of resolved.profile.table) console.log(`  ${line}`)
    console.log(`  Active stage: ${resolved.profile.stage}`)
  }
  console.log(`  ${describeSkillResolution(resolved.invocation)}`)
  console.log(`  ${describePerimeter(resolved.perimeter)}`)
  for (const note of resolved.autonomy.notes) console.log(`  ${note}`)
  // Next to the autonomy notes, because it is the OTHER thing `--autonomous` decides (AC6): a run
  // whose composed skill will approve its own proposals unattended must say so before it spawns.
  const approval = describeApprovalPosture(resolved.invocation, resolved.autonomy.autonomous)
  if (approval !== undefined) console.log(`  ${approval}`)
  console.log(`  Policy: ${resolved.policy.source} · audit ${resolved.policy.auditLocation}`)
  console.log(`  ${describeParallelism(resolved.policy)}`)
  // Truthful per POLICY, not a blanket claim: with a tier under `## Auto-Advance` the invoked
  // skill may merge it itself, and saying "the gate stays human" there would be false.
  console.log(`  ${describeMergePosture(resolved.policy)}`)
  for (const warning of policyWarnings) console.log(chalk.yellow(`  ! ${warning}`))
}

/**
 * Handles `pair-cli run` — the execution adapter (US-451).
 *
 * Composes resolution → refusals → the re-invocation loop. The process logic stays in the skill:
 * this handler decides HOW to invoke, never WHAT to work on (BR1), and never merges (AC10).
 */
export async function handleRunCommand(
  rawConfig: RunCommandConfig,
  fs: FileSystemService,
  callerDeps: RunHandlerDependencies = {},
): Promise<number> {
  if (
    plainConsole({
      isTTY: process.stdout.isTTY,
      output: rawConfig.output,
      verbose: rawConfig.verbose,
    })
  )
    return await withPlainConsole(() => runCommand(rawConfig, fs, callerDeps))
  if (rawConfig.output !== 'json') return await runCommand(rawConfig, fs, callerDeps)
  // US-573 AC3: under --json stdout carries ONLY the NDJSON run events; every human line goes to stderr.
  const log = console.log
  console.log = console.error
  try {
    return await runCommand(rawConfig, fs, callerDeps)
  } finally {
    console.log = log
  }
}

/** A live terminal without --verbose: the driver's technical lines are hidden, a few become plain notes. */
async function withPlainConsole(run: () => Promise<number>): Promise<number> {
  const log = console.log
  console.log = (...args: unknown[]) => {
    const shown = plainNote(format(...args))
    if (shown !== undefined) log(shown)
  }
  try {
    return await run()
  } finally {
    console.log = log
  }
}

async function runCommand(
  rawConfig: RunCommandConfig,
  fs: FileSystemService,
  callerDeps: RunHandlerDependencies,
): Promise<number> {
  if (rawConfig.workflowBatch !== undefined)
    return await handleWorkflowBatch(rawConfig, rawConfig.workflowBatch, { fs, deps: callerDeps })
  if (rawConfig.workflow !== undefined)
    return await handleWorkflowRun(rawConfig, rawConfig.workflow, { fs, deps: callerDeps })
  const mapped = await handleMappedWorkflow(rawConfig, { fs, deps: callerDeps })
  if (mapped !== undefined) return mapped
  if (rawConfig.dispatch !== undefined)
    throw new Error(
      'Select a YAML workflow with pair run <workflow> --card <id>, or configure defaultWorkflow.',
    )
  return await runCommandInner(rawConfig, fs, callerDeps)
}
async function runCommandInner(
  config: RunCommandConfig,
  fs: FileSystemService,
  callerDeps: RunHandlerDependencies,
): Promise<number> {
  const cwd = resolve(config.cwd ?? fs.currentWorkingDirectory())
  const context = resolveContext(config, fs, cwd, true)
  const resolved = resolveRun(config, context, cwd, fs)
  report(resolved, resolved.policy.warnings)
  if (config.dryRun) {
    console.log(chalk.dim('  Dry run: nothing was spawned.'))
    return 0
  }
  assertEngineAvailable(resolved.engine, createExecutableProbe(fs))
  return await driveTrapped(resolved, config, callerDeps)
}

/** US-573: a plain loop run, trapped so Ctrl+C finalizes the live lines and the audit's `loop-end interrupted`. */
async function driveTrapped(
  resolved: ResolvedRun,
  config: RunCommandConfig,
  deps: RunHandlerDependencies,
): Promise<number> {
  return await whileInterruptible(
    () => {},
    () => driveRun(resolved, config, deps),
  )
}
