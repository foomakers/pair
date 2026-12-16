import type { StepLaunch } from '../engine'
import { workflowLabels } from './workflow-labels'

const step = (
  withOptions: Record<string, unknown>,
  inputs: Record<string, unknown> = {},
): StepLaunch =>
  ({
    id: 'l',
    kind: 'labels',
    uses: '',
    with: withOptions,
    inputs: { card: '842', ...inputs },
    contract: {
      inputs: {
        type: 'object',
        properties: Object.fromEntries(Object.keys(inputs).map(k => [k, { type: 'string' }])),
      },
    },
    attempt: 1,
  }) as unknown as StepLaunch

const host = (labels: string[], error: string | null = null) => {
  const writes: unknown[] = []
  const call = async (action: string, _card: string, data?: unknown) => {
    if (action === 'workflow-card') return { labels }
    writes.push(data)
    const { add = [], remove = [] } = data as { add: string[]; remove: string[] }
    return error === null
      ? { added: add, removed: remove, error }
      : { added: [], removed: remove, error }
  }
  return { call, writes }
}

describe('#842 labels executor (AC-2, AC-3, AC-5, AC-6)', () => {
  it('replaces risk and keeps other labels', async () => {
    const { call, writes } = host(['risk:green', 'user story'])
    const result = await workflowLabels(call)(step({ replace: { risk: ['risk:red'] } }))
    expect(result).toMatchObject({ status: 'ok', added: ['risk:red'], removed: ['risk:green'] })
    expect(writes).toEqual([{ add: ['risk:red'], remove: ['risk:green'] }])
  })

  it('writes nothing when the state already holds', async () => {
    const { call, writes } = host(['risk:red'])
    const result = await workflowLabels(call)(step({ replace: { risk: ['risk:red'] } }))
    expect(result).toMatchObject({ status: 'ok', added: [], removed: [] })
    expect(writes).toEqual([])
  })

  it('fails with the adapter error and lists applied and pending', async () => {
    const { call } = host(['risk:green'], 'boom')
    const result = await workflowLabels(call)(step({ replace: { risk: ['risk:red'] } }))
    expect(result).toMatchObject({ status: 'failed', reason: 'boom' })
    expect(result.summary).toContain('pending +[risk:red]')
  })

  it('fails before any write on a missing bound value', async () => {
    const { call, writes } = host(['risk:green'])
    const result = await workflowLabels(call)(
      step({ replace: { risk: ['c.risk'] } }, { 'c.risk': '' }),
    )
    expect(result).toMatchObject({ status: 'failed', reason: 'invalid-inputs' })
    expect(writes).toEqual([])
  })

  it('uses a bound value and rejects a bound conflict before any write', async () => {
    const ok = host(['risk:green'])
    await workflowLabels(ok.call)(step({ replace: { risk: ['c.risk'] } }, { 'c.risk': 'risk:red' }))
    expect(ok.writes).toEqual([{ add: ['risk:red'], remove: ['risk:green'] }])
    const bad = host([])
    const result = await workflowLabels(bad.call)(
      step({ remove: ['x'], add: ['c.x'] }, { 'c.x': 'x' }),
    )
    expect(result).toMatchObject({ status: 'failed', reason: 'invalid-inputs' })
    expect(bad.writes).toEqual([])
  })
})
