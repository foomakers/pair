import { vi } from 'vitest'
import { sessionHost } from './session-host'
import { createMemoryFiles } from '../engine/memory-files'

const fixture = vi.hoisted(() => ({ adoption: undefined as string | undefined }))

vi.mock('../worktree/session', () => ({
  sessionPrLabels: () => ['risk:red'],
  sessionCard: () => ({ labels: ['exposure:yellow'] }),
  sessionPrHead: () => '',
}))
vi.mock('./session-project', () => ({
  workflowScripts: () => '',
  readAdoption: () => '',
  isSafeText: () => true,
}))
vi.mock('./session-files', () => ({ readOptional: () => fixture.adoption }))
vi.mock('../engine', async importOriginal => ({
  ...(await importOriginal<typeof import('../engine')>()),
  identityOf: () => ({ card: '713' }),
}))

it('#713 F4 snapshots the session PR risk floor', async () => {
  const host = sessionHost(
    { main: '/repo', cwd: '/repo', scriptDir: '/repo' },
    { dir: '/run', files: createMemoryFiles() },
    { worktree: '/repo', steps: [] },
  )
  expect(await host.readPrRiskFloor?.(42)).toBe('red')
})

it('#713 F13 supplies the adopted family to card facts', async () => {
  fixture.adoption = '## Tag Projection\nActive: exposure\n'
  const host = sessionHost(
    { main: '/repo', cwd: '/repo', scriptDir: '/repo' },
    { dir: '/run', files: createMemoryFiles() },
    { worktree: '/repo', steps: [] },
  )
  expect((await host.card?.({}))?.riskTagFamily).toBe('exposure')
  expect(host.riskTagFamily?.()).toBe('exposure')
  fixture.adoption = undefined
})

it('#917 AC1: gives the eligibility check the session worktree', () => {
  const host = sessionHost(
    { main: '/repo', cwd: '/repo', scriptDir: '/repo' },
    { dir: '/run', files: createMemoryFiles() },
    { worktree: '/worktrees/917', steps: [] },
  )
  expect(host.eligibility?.worktree).toBe('/worktrees/917')
})
