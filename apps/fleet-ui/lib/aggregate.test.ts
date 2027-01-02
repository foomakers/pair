import { describe, expect, it } from 'vitest'
import type { Run } from '../app/fleet'
import { aggregate, groupBy } from './aggregate'

// #889 AC1–3. Run keys are unique within a repository.
const first = {
  repo: 'org/api',
  runnerId: 'east',
  runId: '1',
  runKey: 'east:1',
  state: 'running',
  workflow: 'build',
  observedAt: '2026-12-10T12:00:00Z',
  source: 'runner',
  progress: { done: 1, total: 2 },
  tokens: { measured: 10, estimated: 2, unknown: 1 },
}
const second = {
  ...first,
  repo: 'org/web',
  progress: { done: 2, total: 8 },
  tokens: { measured: 0, estimated: 0, unknown: 0 },
}
const third = {
  ...first,
  runnerId: 'west',
  runKey: 'west:1',
  state: 'parked',
  workflow: 'review',
  progress: { done: 0, total: 0 },
  tokens: { measured: 7, estimated: 3, unknown: 2 },
}
const runs = [first, second, third, first]

describe('Fleet run comparisons', () => {
  it('sums units and known tokens across selected groups, counting unknown components', () => {
    const other = { ...first, repo: 'org/other' }
    const groups = groupBy([...runs, other], 'repo')
    expect(aggregate(groups, ['org/api', 'org/web'])).toEqual({
      count: 3,
      done: 3,
      total: 10,
      measured: 17,
      estimated: 5,
      unknown: 3,
    })
  })

  it.each([
    ['repo', 'org/api', 'org/web', [first, third]],
    ['machine', 'east', 'west', [first, second]],
    ['workflow', 'build', 'review', [first, second]],
    ['state', 'running', 'parked', [first, second]],
  ] as const)('partitions by %s without duplicate executions', (by, a, b, members) => {
    const groups = groupBy(runs, by)
    expect([...groups.keys()]).toEqual([a, b])
    expect(groups.get(a)).toEqual(members)
    expect([...groups.values()].flat()).toHaveLength(3)
  })

  it('uses all filtered runs by default and flags missing telemetry', () => {
    const legacy: Run = { ...second }
    delete legacy.tokens
    delete legacy.workflow
    const groups = groupBy([first, legacy], 'workflow')
    expect(groups.size).toBe(2)
    expect(aggregate(groups, [])).toMatchObject({ count: 2, total: 10, unknown: 2 })
  })

  it('keeps a selection with no matches empty', () => {
    expect(aggregate(groupBy(runs, 'machine'), ['absent'])).toEqual({
      count: 0,
      done: 0,
      total: 0,
      measured: 0,
      estimated: 0,
      unknown: 0,
    })
  })
})
