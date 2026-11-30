import cp, { execFileSync, spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { installUnitBoundaryGuard, UnitBoundaryError } from './unit-boundary-guard'

describe('installUnitBoundaryGuard', () => {
  it('rejects direct, sync and helper-mediated spawns; restores after', () => {
    const original = cp.execFileSync
    const restore = installUnitBoundaryGuard()
    const viaHelper = () => execFileSync('git', ['--version'])
    try {
      expect(() => spawn('git', ['--version'])).toThrow(UnitBoundaryError)
      expect(viaHelper).toThrow(UnitBoundaryError)
    } finally {
      restore()
    }
    expect(cp.execFileSync).toBe(original)
  })
})
