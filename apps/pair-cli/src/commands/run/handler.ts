import { format } from 'util'
import { join } from 'node:path'
import { loadConfigWithOverrides } from '#config'
import { mainCheckout } from './main-checkout'
import { runHostProcess } from './host-process'
import { workflowScripts } from './workflow-facts'
import { plainConsole, plainNote } from './plain-console'
import type { FileSystemService } from '@pair/content-ops'
import { type RunCommandConfig } from './parser'
import { handleMappedWorkflow, handleWorkflowBatch } from './workflow-batch'
import { handleWorkflowRun } from './workflow-host'
import type { RunHandlerDependencies } from './run-context'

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
  const project = loadConfigWithOverrides(fs, { projectRoot: main }).config
  const script = join(workflowScripts(fs, project, main), 'worktree.mjs')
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
  console.log(JSON.stringify(JSON.parse(result.stdout), null, 2))
  return 0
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
  throw new Error(
    'Select a YAML workflow with pair run <workflow> --card <id>, or configure defaultWorkflow.',
  )
}
