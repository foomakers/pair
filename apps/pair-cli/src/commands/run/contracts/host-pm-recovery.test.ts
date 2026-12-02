import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import {
  call,
  cases,
  hosts,
  isReal,
  scripts,
  type Case,
} from '../../../test-utils/host-pm-recovery-cases'
import { resolve as resolveTestDir } from 'node:path'

const TEST_DIR = resolveTestDir(__dirname, '..')

// #601 AC1/AC4: real adapters, fake transport (spawnSync) and fake time. Real sh/curl cases: host-pm-recovery.integration.test.ts.
const root = resolve(TEST_DIR, '../../../../..')

async function runAdapter(row: Case) {
  const { default: definition } = await import(
    pathToFileURL(resolve(root, scripts, `host/${row.host}.mjs`)).href
  )
  const delays: number[] = []
  const timeouts: number[] = []
  const requests: string[] = []
  let elapsed = 0
  let attempts = 0
  vi.stubEnv('LINEAR_API_KEY', 'fixture-not-a-secret')
  vi.spyOn(Date, 'now').mockImplementation(() => elapsed)
  vi.spyOn(Atomics, 'wait').mockImplementation((_array, _index, _value, ms) => {
    delays.push(Number(ms))
    elapsed += row.oversleep ? 30_001 : Number(ms)
    return 'timed-out'
  })
  vi.spyOn(childProcess, 'spawnSync').mockImplementation(((
    bin: string,
    _args: unknown,
    opts: unknown,
  ) => {
    const o = opts as { input?: string; timeout?: number }
    if (bin === 'git') return { pid: 1, status: 0, signal: null, stdout: '', stderr: '' }
    requests.push(String(o?.input ?? ''))
    const reply = row.replies[Math.min(attempts++, row.replies.length - 1)]!
    timeouts.push(Number(o?.timeout))
    elapsed += row.elapsedPerCall ?? 0
    return {
      pid: 1,
      output: [null, reply.stdout, reply.stderr],
      stdout: reply.stdout,
      stderr: reply.stderr,
      status: reply.code,
      signal: null,
    }
  }) as unknown as typeof childProcess.spawnSync)
  // azure-devops stages the request body in a temp dir for curl: fake that boundary too.
  vi.spyOn(fs, 'mkdtempSync').mockReturnValue('/fake-tmp')
  vi.spyOn(fs, 'writeFileSync').mockReturnValue(undefined)
  vi.spyOn(fs, 'rmSync').mockReturnValue(undefined)
  syncBuiltinESMExports()
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  try {
    const adapter = definition.instantiate({
      azBin: 'az',
      curlBin: 'curl',
      team: 'ENG',
      wayOfWorking: '',
    })
    let value: unknown
    let error: unknown
    try {
      value = call(adapter, row)
    } catch (caught) {
      error = caught
    }
    return { value, error, delays, timeouts, attempts, requests, elapsed }
  } finally {
    vi.restoreAllMocks()
    syncBuiltinESMExports()
    vi.unstubAllEnvs()
  }
}

it.each(cases.filter(row => !isReal(row)))('r0-3 $id', async row => {
  const result = await runAdapter(row)
  expect(result.attempts).toBe(row.attempts)
  expect(result.delays).toEqual(row.delays)
  if (row.operation === 'commentOnCard')
    expect(
      result.requests.filter(input => JSON.parse(input).query.startsWith('mutation ')),
    ).toHaveLength(1)
  if (row.kind) expect(result.error).toMatchObject({ kind: row.kind })
  else {
    expect(result.error).toBeUndefined()
    expect(result.value).toEqual(row.value)
  }
  expect(result.timeouts.every(ms => ms > 0 && ms <= 30_000)).toBe(true)
  if (row.expectedTimeouts) expect(result.timeouts).toEqual(row.expectedTimeouts)
  if (row.expectedElapsed !== undefined) expect(result.elapsed).toBe(row.expectedElapsed)
  if (row.operation === 'updateCard') expect(result.requests).toHaveLength(1)
  if (row.attempts === 4 && row.delays.length === 3 && !row.expectedTimeouts)
    expect(result.timeouts).toEqual([30_000, 29_000, 27_000, 23_000])
})

it('covers both hosts', () => {
  for (const host of hosts) expect(cases.some(row => row.host === host && !isReal(row))).toBe(true)
})
