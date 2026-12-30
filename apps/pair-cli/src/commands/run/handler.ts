import { format } from 'util'
import { worktreeInventoryAsset } from './worktree-inventory-asset'
import { mainCheckout } from './main-checkout'
import { runHostProcess } from './host-process'
import { plainConsole, plainNote } from './plain-console'
import type { FileSystemService } from '@pair/content-ops'
import { type RunCommandConfig } from './parser'
import { handleMappedWorkflow, handleWorkflowBatch } from './workflow-batch'
import { handleWorkflowRun } from './workflow-host'
import { runLimits, type RunHandlerDependencies, type RunUsage } from './run-context'

/** `pair-cli run <workflow>` — runs a YAML workflow; the delivery cycle path was removed (#710). */

/**
 * Handles `pair-cli run`.
 *
 * Composes resolution → refusals → the re-invocation loop. The process logic stays in the skill:
 * this handler decides HOW to invoke, never WHAT to work on (BR1), and never merges (AC10).
 */
export async function handleRunCommand(
  rawConfig: RunCommandConfig,
  fs: FileSystemService,
  callerDeps: RunHandlerDependencies = {},
): Promise<number> {
  if (rawConfig.worktreeInventory) return runWorktreeInventory(rawConfig, fs)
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

async function runWorktreeInventory(
  rawConfig: RunCommandConfig,
  fs: FileSystemService,
): Promise<number> {
  const main = mainCheckout(rawConfig.cwd ?? process.cwd())
  // Inventory is a read-only CLI maintenance action, not a project workflow.
  // Never execute an inventory script supplied by the inspected checkout.
  const script = worktreeInventoryAsset(fs)
  const result = await runHostProcess(
    process.execPath,
    [script, 'inventory', '--main', main],
    main,
    { timeout: 10 * 60_000 },
  )
  if (result.status !== 0)
    throw new Error(
      result.error?.message ??
        (result.stderr.trim() || result.stdout.trim() || 'worktree inventory failed'),
    )
  // This maintenance action returns one JSON document, not workflow NDJSON events.
  const inventory: unknown = JSON.parse(result.stdout)
  if (!validInventory(inventory)) throw new Error('worktree inventory returned invalid evidence')
  console.log(JSON.stringify(inventory, null, 2))
  return 0
}

function validInventory(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Record<string, unknown>
  return (
    typeof row['main'] === 'string' &&
    typeof row['root'] === 'string' &&
    typeof row['estimatedBytes'] === 'number' &&
    Number.isFinite(row['estimatedBytes']) &&
    Array.isArray(row['entries']) &&
    row['entries'].every(validInventoryEntry)
  )
}

function validInventoryEntry(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Record<string, unknown>
  return (
    typeof row['path'] === 'string' &&
    typeof row['state'] === 'string' &&
    typeof row['reason'] === 'string' &&
    (row['bytes'] === null || (typeof row['bytes'] === 'number' && Number.isFinite(row['bytes'])))
  )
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
  const limits = rawConfig.limits && runLimits(rawConfig.limits, callerDeps.workflow?.clock?.now)
  const services = { fs, deps: callerDeps, limits }
  try {
    if (rawConfig.limits) console.log(`  Run limits: ${rawConfig.limits.flags}`)
    if (rawConfig.workflowBatch !== undefined)
      return await handleWorkflowBatch(rawConfig, rawConfig.workflowBatch, services)
    if (rawConfig.workflow !== undefined)
      return await handleWorkflowRun(rawConfig, rawConfig.workflow, services)
    const mapped = await handleMappedWorkflow(rawConfig, services)
    if (mapped !== undefined) return mapped
    throw new Error(
      'Select a YAML workflow with pair run <workflow> --card <id>, or configure defaultWorkflow.',
    )
  } finally {
    if (limits) printUsage(limits.finish())
  }
}

function printUsage({ elapsedMs, windowMs, tokenBudget, tokens }: RunUsage) {
  const parts = []
  if (windowMs !== undefined) parts.push(`${elapsedMs / 1000}s/${windowMs / 1000}s elapsed`)
  if (tokenBudget !== undefined) {
    const estimate = tokens.source === 'estimated' ? ' (estimated)' : ''
    parts.push(`${tokens.value ?? 'unknown'}/${tokenBudget} tokens${estimate}`)
  }
  if (parts.length) console.log(`  Run usage: ${parts.join(' · ')}`)
  if (tokenBudget !== undefined && tokens.unknown)
    console.log(`  Unknown tokens: ${tokens.unknown.join(', ')}`)
}
