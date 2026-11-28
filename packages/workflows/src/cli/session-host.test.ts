import { vi } from 'vitest'
import { sessionHost } from './session-host'
import { createMemoryFiles } from '../engine/memory-files'

vi.mock('../worktree/session', () => ({
  sessionPrLabels: () => ['risk:red'],
  sessionCard: () => ({}),
  sessionPrHead: () => '',
}))
vi.mock('./session-project', () => ({
  cycleScripts: () => '',
  readAdoption: () => '',
  isSafeText: () => true,
}))
vi.mock('./session-files', () => ({ readOptional: () => undefined }))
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
