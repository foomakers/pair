import { beforeEach, vi } from 'vitest'
import { sessionHost } from './session-host'
import { FROZEN_CONFIGURATION, type StepLaunch } from '../engine'
import { createMemoryFiles } from '../engine/memory-files'
import { runHostProcess } from '../worktree/host-process'

const fixture = vi.hoisted(() => ({ adoption: undefined as string | undefined }))
const card = { id: '713', labels: ['exposure:yellow'], boardState: 'Review' }
const pr = { head: 'a'.repeat(40), labels: ['risk:red'] }
const configuration =
  'version: 1\nname: session\ndefaults: { engine: claude }\nhost-command-timeout-seconds: 1\n'

vi.mock('../worktree/session', () => ({
  sessionPrLabels: () => pr.labels,
  sessionCard: () => card,
  sessionPrHead: () => pr.head,
}))
vi.mock('../worktree/host-process', () => ({ runHostProcess: vi.fn() }))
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

beforeEach(() => {
  vi.mocked(runHostProcess).mockImplementation(async (_bin, [, action], _cwd, options) => {
    if (options?.timeout === 1000) return { status: null, stdout: '', stderr: '', timedOut: true }
    const facts = {
      'workflow-card': card,
      'workflow-cards': { cards: [{ ...card, assignees: ['dev'] }] },
      'workflow-pr-head': pr,
      'pr-labels': pr,
    }
    return { status: 0, stdout: JSON.stringify(facts[action as keyof typeof facts]), stderr: '' }
  })
})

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

const step: StepLaunch = {
  id: 'step',
  kind: 'generic',
  uses: 'x',
  with: {},
  inputs: {},
  attempt: 1,
}
const result = { status: 'ok', summary: 'done', pr: 42 } as const

it.each([
  ['card condition', (host: ReturnType<typeof sessionHost>) => host.card!({})],
  ['card result', (host: ReturnType<typeof sessionHost>) => host.readResultFacts!(step, result)],
  [
    'implementation result',
    (host: ReturnType<typeof sessionHost>) =>
      host.readResultFacts!({ ...step, kind: 'implement' }, result),
  ],
  ['PR risk floor', (host: ReturnType<typeof sessionHost>) => host.readPrRiskFloor!(42)],
] as const)('#923 F1 applies the frozen host deadline to %s', async (_name, read) => {
  const files = createMemoryFiles({
    [`/run/${FROZEN_CONFIGURATION}`]: configuration,
  })
  const host = sessionHost(
    { main: '/repo', cwd: '/repo', scriptDir: '/repo' },
    { dir: '/run', files },
    { worktree: '/repo', steps: [] },
  )
  await expect(read(host)).rejects.toThrow(
    'host command timed out after 1000 ms. Set host-command-timeout-seconds',
  )
})

it('#923 F1 preserves the compound PM deadline for assignee facts', async () => {
  const files = createMemoryFiles({
    [`/run/${FROZEN_CONFIGURATION}`]: configuration,
  })
  const host = sessionHost(
    { main: '/repo', cwd: '/repo', scriptDir: '/repo' },
    { dir: '/run', files },
    { worktree: '/repo', steps: [] },
  )
  expect((await host.card!({ assignee: 'dev' })).assignees).toEqual(['dev'])
  expect(runHostProcess).toHaveBeenLastCalledWith(
    process.execPath,
    ['workflow-facts.mjs', 'workflow-cards', '', '{"cards":"713"}'],
    '/repo',
    { timeout: 180_000, env: { PAIR_HOST_COMMAND_TIMEOUT_MS: undefined } },
  )
})
