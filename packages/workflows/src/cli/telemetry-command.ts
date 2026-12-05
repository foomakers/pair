import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { diagnosticMain } from '../worktree/session'
import { brainstormTelemetry } from './brainstorm-telemetry'
import { loadSessionProjectConfig, sessionFiles } from './session-files'
import { inventoryHistory } from './telemetry-inventory'
import { reconcileHistory } from './telemetry-import'
import { readHistory } from './telemetry-read'
import { DEFAULT_WORKING_PATH, resolveWorkingPathOverride } from './working-area'

export function telemetryCommand([mode, ...args]: string[]) {
  if (mode === 'brainstorm') return themeCommand(args)
  if (mode !== 'inventory' && mode !== 'import' && mode !== 'verify' && mode !== 'read')
    throw new Error(
      'usage: workflow.mjs telemetry inventory|import|verify|read [--working path] [--runs path] [--source directory-or-zip]',
    )
  const { values } = parseArgs({
    args,
    options: {
      working: { type: 'string' },
      runs: { type: 'string' },
      source: { type: 'string', multiple: true },
      run: { type: 'string' },
    },
  })
  const { runs, retained, sources } = historyPaths(values)
  const result = inventoryHistory(runs, sources)
  if (mode === 'read')
    return readHistory(result, values.runs === undefined ? retained : undefined, values.run)
  if (mode !== 'inventory') return reconcileHistory(result, retained, runs, mode)
  return { instances: result.instances.length, sources: result.sources }
}

function themeCommand(args: string[]) {
  const {
    values,
    positionals: [event, ...extra],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      working: { type: 'string' },
      theme: { type: 'string' },
      engine: { type: 'string' },
      telemetry: { type: 'boolean' },
      restart: { type: 'boolean' },
      status: { type: 'string' },
    },
  })
  if ((event !== 'start' && event !== 'record') || extra.length > 0 || !values.theme)
    throw new Error(
      'usage: workflow.mjs telemetry brainstorm start|record --theme name [--telemetry]',
    )
  if (values.telemetry !== true) return { enabled: false }
  return brainstormTelemetry(
    workingPath(diagnosticMain(process.cwd()), values.working),
    values.theme,
    event,
    {
      restart: values.restart === true,
      ...(values.status !== undefined && { status: values.status }),
      ...(values.engine !== undefined && { engine: values.engine }),
    },
  )
}

const workingPath = (main: string, override: string | undefined) =>
  override === undefined
    ? resolve(main, resolveWorkingPathOverride(loadSessionProjectConfig(main)))
    : resolve(override)

function historyPaths(values: { working?: string; runs?: string; source?: string[] }) {
  const main = diagnosticMain(process.cwd())
  const working = workingPath(main, values.working)
  const runs = values.runs ?? join(working, 'runs')
  if (values.runs !== undefined && !sessionFiles.existsSync(runs))
    throw new Error(`runs directory not found: ${runs}`)
  const defaultRuns = join(main, DEFAULT_WORKING_PATH, 'runs')
  const sources = [...(values.source ?? [])]
  if (
    values.working === undefined &&
    values.runs === undefined &&
    sessionFiles.existsSync(defaultRuns)
  )
    sources.push(defaultRuns)
  return { runs, retained: join(working, 'telemetry'), sources }
}
