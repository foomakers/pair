import cp from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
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

// Mutating fs ops (sync, callback, promises). Reads stay open: the runner and fixtures load through them.
const FS_WRITERS = [
  'mkdtemp',
  'mkdir',
  'writeFile',
  'appendFile',
  'rm',
  'rmdir',
  'unlink',
  'rename',
  'copyFile',
  'cp',
  'symlink',
  'truncate',
  'chmod',
  'createWriteStream',
]

const NET_CALLS: [Record<string, unknown>, string[]][] = [
  [http as never, ['request', 'get']],
  [https as never, ['request', 'get']],
  [net as never, ['connect', 'createConnection']],
]

export class UnitBoundaryError extends Error {
  constructor(call: string) {
    super(
      `Module-lane test used a real boundary (${call}). Inject the boundary, or move the case to *.integration.test.ts / *.e2e.test.ts.`,
    )
  }
}

/** Replaces real subprocess, fs-write and network entry points with throwing stubs; returns the restorer. Patches the shared builtins, so helper-mediated and sync/async/promise calls are caught alike. */
export function installUnitBoundaryGuard(): () => void {
  const patches: [Record<string, unknown>, string, unknown][] = []
  const block = (obj: Record<string, unknown>, name: string, label: string) => {
    if (typeof obj[name] !== 'function') return
    patches.push([obj, name, obj[name]])
    obj[name] = () => {
      throw new UnitBoundaryError(label)
    }
  }
  const spawners = cp as unknown as Record<string, unknown>
  for (const name of SPAWNERS) block(spawners, name, `child_process.${name}`)
  const f = fs as unknown as Record<string, unknown>
  const fp = fs.promises as unknown as Record<string, unknown>
  for (const n of FS_WRITERS)
    for (const [obj, label, key] of [
      [f, 'fs', n],
      [f, 'fs', `${n}Sync`],
      [fp, 'fs.promises', n],
    ] as const)
      block(obj, key, `${label}.${key}`)
  for (const [obj, names] of NET_CALLS) for (const n of names) block(obj, n, `network.${n}`)
  const g = globalThis as unknown as Record<string, unknown>
  block(g, 'fetch', 'fetch')
  syncBuiltinESMExports()
  return () => {
    for (const [obj, name, fn] of patches) obj[name] = fn
    syncBuiltinESMExports()
  }
}
