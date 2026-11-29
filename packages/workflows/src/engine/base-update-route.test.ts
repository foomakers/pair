import { runGate, type FactReader } from '../checks'
import { next, record, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'

const workflow = {
  file: 'delivery.yaml',
  text: `version: 1
name: delivery
steps:
  gate: { kind: gate }
  align:
    kind: generic
    skill: align
    when: { output: gate.result, is: [update-required] }
  approve: { kind: approval }
`,
}
const facts = (over: Partial<FactReader> = {}): FactReader => ({
  ci: async () => 'green',
  head: async () => 'h1',
  reviewedHead: async () => 'h1',
  reviewApproved: async () => true,
  openPrerequisites: async () => [],
  baseUpdate: async () => 'current',
  ...over,
})

async function route(over: Partial<FactReader>) {
  const run: RunDirectory = { files: createMemoryFiles(), dir: '/runs/752' }
  await start(run, workflow, { card: '752' })
  await next(run)
  const result = await runGate(
    { checks: ['head-unchanged', 'ci-green', 'base-current'] },
    { registry: {}, run: async () => ({ code: 0, output: '' }), facts: facts(over) },
  )
  await record(run, 'gate', result)
  return { result, after: await next(run) }
}

describe('gate alignment route (#752 AC2)', () => {
  it('routes a required update to alignment', async () => {
    const { result, after } = await route({ baseUpdate: async () => 'required' })
    expect(result).toMatchObject({ status: 'ok', result: 'update-required' })
    expect(after.ready.map(step => step.id)).toEqual(['align'])
  })

  it('returns current explicitly', async () => {
    const { result } = await route({ baseUpdate: async () => 'current' })
    expect(result).toMatchObject({ status: 'ok', result: 'current' })
  })

  it('advances to approval when current', async () => {
    const { after } = await route({ baseUpdate: async () => 'current' })
    expect(after.skipped).toEqual([{ id: 'align', kind: 'generic' }])
    expect(after.ready.map(step => step.id)).toEqual(['approve'])
  })

  it.each([
    ['head moved', { head: async () => 'h2' }, 'failed', 'head-changed'],
    ['CI failed', { ci: async () => 'red' as const }, 'failed', 'ci-red'],
    [
      'policy unreadable',
      {
        baseUpdate: async (): Promise<'required'> => {
          throw new Error('unreadable')
        },
      },
      'blocked',
      'fact-unreadable',
    ],
  ])('%s stops before alignment', async (_label, over, status, reason) => {
    const { result, after } = await route({ baseUpdate: async () => 'required', ...over })
    expect(result).toMatchObject({ status, reason })
    expect(after.ready).toEqual([])
    expect(after.run).not.toBe('running')
  })
})
