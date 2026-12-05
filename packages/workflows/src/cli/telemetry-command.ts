import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { diagnosticMain } from '../worktree/session'
import { loadSessionProjectConfig } from './session-files'
import { inventoryHistory } from './telemetry-inventory'
import { reconcileHistory } from './telemetry-import'
import { resolveWorkingPathOverride } from './working-area'

export function telemetryCommand([mode, ...args]: string[]) {
  if (mode !== 'inventory' && mode !== 'import' && mode !== 'verify')
    throw new Error(
      'usage: workflow.mjs telemetry inventory|import|verify [--working path] [--runs path] [--source directory-or-zip]',
    )
  const { values } = parseArgs({
    args,
    options: {
      working: { type: 'string' },
      runs: { type: 'string' },
      source: { type: 'string', multiple: true },
    },
  })
  const main = diagnosticMain(process.cwd())
  const working =
    values.working === undefined
      ? resolve(main, resolveWorkingPathOverride(loadSessionProjectConfig(main)))
      : resolve(values.working)
  const runs = values.runs ?? join(working, 'runs')
  const result = inventoryHistory(runs, values.source ?? [])
  if (mode !== 'inventory') return reconcileHistory(result, join(working, 'telemetry'), runs, mode)
  return { instances: result.instances.length, sources: result.sources }
}
