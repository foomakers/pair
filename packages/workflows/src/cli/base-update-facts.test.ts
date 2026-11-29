import { stepFacts } from './workflow-facts'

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
