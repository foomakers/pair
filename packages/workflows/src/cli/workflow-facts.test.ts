import type { HostProcess } from '../worktree/host-process'
import { cardEligibility, runWorkflowOperation, stepFacts } from './workflow-facts'

it('#923 AC2 relays the configured process budget to the host adapter', async () => {
  const launch = vi.fn<HostProcess>(async () => ({ status: 0, stdout: '{}', stderr: '' }))
  const request = { action: 'approval-target', card: '923', hostCommandTimeoutMs: 90_000 }

  await runWorkflowOperation(launch, () => '/scripts', '/repo', request)

  expect(launch.mock.calls[0]?.[3]).toMatchObject({
    timeout: 90_000,
    env: { PAIR_HOST_COMMAND_TIMEOUT_MS: '90000' },
  })
})

const head = 'a'.repeat(40)
const launch = {
  id: 'gate',
  kind: 'gate' as const,
  uses: '',
  attempt: 1,
  with: { checks: ['head-unchanged', 'base-current'] },
  inputs: { card: '752', reviewedHead: head },
}

describe('base update policy fact (#752 AC2)', () => {
  it('reads the host decision pinned to the reviewed head', async () => {
    const operation = vi.fn(async () => 'required')
    const facts = stepFacts(operation, launch) as ReturnType<typeof stepFacts> & {
      baseUpdate(): Promise<string>
    }
    await expect(facts.baseUpdate()).resolves.toBe('required')
    expect(operation).toHaveBeenCalledWith({
      action: 'base-update',
      card: '752',
      data: { expectedHead: head },
    })
  })

  it('rejects an unrecognized host response', async () => {
    const facts = stepFacts(async () => 'unknown', launch) as ReturnType<typeof stepFacts> & {
      baseUpdate(): Promise<string>
    }
    await expect(facts.baseUpdate()).rejects.toThrow(/unreadable/i)
  })
})

describe('#917 card facts for the eligibility check', () => {
  const read = (answer: unknown) => {
    const operation = vi.fn(async () => answer)
    const { eligibility } = cardEligibility(operation, '/worktrees/917')
    return { operation, eligibility }
  }
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('AC1, AC2: reads closed and assignees through the PM adapter, with the worktree to keep', async () => {
    const card = { id: '917', closed: true, assignees: ['alice'], labels: ['x'], title: 'A card' }
    const { operation, eligibility } = read({ cards: [card] })
    await expect(eligibility?.read('917')).resolves.toEqual({ closed: true, assignees: ['alice'] })
    expect(eligibility?.worktree).toBe('/worktrees/917')
    expect(operation.mock.calls).toEqual([
      [{ action: 'workflow-cards', card: '', data: { cards: '917' } }],
    ])
  })

  it.each([
    ['the adapter error', { cards: [{ id: '917', error: 'card-unreadable: gone' }] }, /gone/],
    ['a missing card', { cards: [] }, /917/],
    ['a card without assignees', { cards: [{ id: '917', closed: false }] }, /917/],
  ])('AC4: rejects %s', async (_name, answer, message) => {
    await expect(read(answer).eligibility?.read('917')).rejects.toThrow(message)
  })

  it('rollback: PAIR_RUN_ELIGIBILITY=off turns the check off', () => {
    vi.stubEnv('PAIR_RUN_ELIGIBILITY', 'off')
    expect(read({}).eligibility).toBeUndefined()
  })
})
