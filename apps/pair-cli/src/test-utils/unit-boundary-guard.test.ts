import cp, { execFileSync, spawn } from 'node:child_process'
import fs, { mkdtempSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { request } from 'node:http'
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
    expect(execFileSync).toBe(original)
  })

  it('rejects fs writes (sync, promise), network and fetch; reads pass; restores after', () => {
    const before = fs.mkdtempSync
    const restore = installUnitBoundaryGuard()
    const viaHelper = () => mkdtemp(`${tmpdir()}/x-`)
    try {
      expect(() => mkdtempSync(`${tmpdir()}/x-`)).toThrow(UnitBoundaryError)
      expect(viaHelper).toThrow(UnitBoundaryError)
      expect(() => request('http://127.0.0.1:1')).toThrow(UnitBoundaryError)
      expect(() => fetch('http://127.0.0.1:1')).toThrow(UnitBoundaryError)
      expect(readFileSync(__filename, 'utf8')).toContain('installUnitBoundaryGuard')
    } finally {
      restore()
    }
    expect(fs.mkdtempSync).toBe(before)
  })
})
