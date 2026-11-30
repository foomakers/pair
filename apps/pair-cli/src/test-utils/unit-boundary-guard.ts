import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'

const SPAWNERS = [
  'spawn',
  'spawnSync',
  'exec',
  'execSync',
  'execFile',
  'execFileSync',
  'fork',
] as const

export class UnitBoundaryError extends Error {
  constructor(call: string) {
    super(
      `Module-lane test used a real subprocess (child_process.${call}). Inject the boundary, or move the case to *.integration.test.ts / *.e2e.test.ts.`,
    )
  }
}

/** Replaces every child_process spawner with a throwing stub; returns the restorer. Patches the shared builtin, so helper-mediated and sync/async calls are caught alike. */
export function installUnitBoundaryGuard(): () => void {
  const target = cp as unknown as Record<string, unknown>
  const originals = SPAWNERS.map(name => [name, target[name]] as const)
  for (const name of SPAWNERS)
    target[name] = () => {
      throw new UnitBoundaryError(name)
    }
  syncBuiltinESMExports()
  return () => {
    for (const [name, fn] of originals) target[name] = fn
    syncBuiltinESMExports()
  }
}
