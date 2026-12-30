import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileSystemService } from '@pair/content-ops'
import { lockMachine } from './local'

const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = fileSystemService

describe('lockMachine', () => {
  let home: string
  let file: string
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'pair-fleet-'))
    mkdirSync(join(home, '.pair/fleet'), { recursive: true })
    file = join(home, '.pair/fleet/fleet.pid')
    vi.stubEnv('HOME', home)
    // No `ps`, as in a minimal container: a live PID alone counts as running.
    vi.stubEnv('PATH', home)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  // #884 F-2: PIDs repeat in a container, so an unclean stop can leave the PID of the next process.
  it('replaces a stale PID equal to its own', async () => {
    writeFileSync(file, `${process.pid}\n`)
    await lockMachine(fileSystemService)
    expect(readFileSync(file)).toBe(`${process.pid}\n`)
  })

  it('refuses while another process is alive', async () => {
    writeFileSync(file, `${process.ppid}\n`)
    await expect(lockMachine(fileSystemService)).rejects.toThrow(
      `already running (PID ${process.ppid})`,
    )
  })
})
