import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StepLaunch } from '../engine'
import type { HostProcess } from '../worktree/host-process'

async function launchGate(
  run: HostProcess,
  envTimeout: string | undefined,
  options: StepLaunch['with'],
) {
  vi.stubEnv('PAIR_GATE_TIMEOUT_MS', envTimeout)
  vi.resetModules()
  const { hostGateRunners } = await import('./workflow-kinds')
  return hostGateRunners(run).performHostKind(
    { quality: 'pnpm quality-gate' },
    '/worktree',
  )({
    id: 'gate',
    kind: 'gate',
    uses: '',
    attempt: 1,
    inputs: { card: '923' },
    with: { gates: ['quality'], ...options },
  })
}

afterEach(() => vi.unstubAllEnvs())

describe('gate command timeout (#923 AC1, AC3, AC6)', () => {
  it.each([
    ['declared before environment', '70000', { 'command-timeout-minutes': 2 }, 120_000],
    ['environment fallback', '70000', {}, 70_000],
    ['default with only the CI wait set', undefined, { 'timeout-minutes': 1 }, 600_000],
  ] as const)('uses the %s limit for the command', async (_source, env, options, timeout) => {
    const run = vi.fn<HostProcess>(async () => ({ status: 0, stdout: '', stderr: '' }))

    expect((await launchGate(run, env, options)).status).toBe('ok')
    expect(run).toHaveBeenCalledWith('sh', ['-c', 'pnpm quality-gate'], '/worktree', { timeout })
  })

  it('names the expired limit and its configuration key', async () => {
    const run: HostProcess = async () => ({
      status: null,
      stdout: '',
      stderr: '',
      timedOut: true,
      error: new Error('ETIMEDOUT'),
    })

    const result = await launchGate(run, undefined, { 'command-timeout-minutes': 2 })
    const diagnostic = `${result.summary} ${result.detail}`
    expect(result.status).toBe('failed')
    expect(diagnostic).toMatch(
      /\b(?:120000\s*ms|120\s*s(?:ec(?:onds?)?)?\b|2\s*m(?:in(?:utes?)?)?\b)/i,
    )
    expect(diagnostic).toContain('with.command-timeout-minutes')
  })
})
