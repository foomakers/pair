import { describe, expect, it } from 'vitest'
import type { Operator } from '../http'
import { grantPolicy } from './can'

const hosted = { mode: 'hosted', githubId: 17, login: 'ada' } satisfies Operator
const local: Operator = { mode: 'local', login: 'local' }
const repoKey = 'fleet/Pair'
const grants = ['view', 'transcript', 'control', 'launch', 'approve'] as const

describe('#893 T-2 repository grants', () => {
  it.each(grants)('granting %s permits only that action', grant => {
    const { can } = grantPolicy([{ githubId: 17, repoKey, grant }])
    expect(grants.filter(action => can(hosted, repoKey, action))).toEqual([grant])
  })

  it('denies access without a matching GitHub id and exact runner key', () => {
    const { can } = grantPolicy([{ githubId: 17, repoKey, grant: 'view' }])
    expect(can({ ...hosted, githubId: 18 }, repoKey, 'view')).toBe(false)
    expect(can(hosted, repoKey.toLowerCase(), 'view')).toBe(false)
    const empty = grantPolicy([])
    expect(grants.filter(action => empty.can(hosted, repoKey, action))).toEqual([])
  })

  it('AC2 lists only observed repositories with view for this operator', () => {
    const { allowedRepos } = grantPolicy([
      { githubId: 17, repoKey, grant: 'view' },
      { githubId: 17, repoKey: 'org/unseen', grant: 'view' },
      { githubId: 17, repoKey: 'org/logs', grant: 'transcript' },
      { githubId: 18, repoKey: 'org/other', grant: 'view' },
    ])
    expect(allowedRepos(hosted, ['org/logs', 'org/other', repoKey])).toEqual([repoKey])
  })

  it('AC4 local operators see all repositories and lack approve', () => {
    const { can, allowedRepos } = grantPolicy([])
    const repos = [repoKey, 'org/other']
    expect(allowedRepos(local, repos)).toEqual(repos)
    expect(grants.filter(action => can(local, repoKey, action))).toEqual([
      'view',
      'transcript',
      'control',
      'launch',
    ])
  })
})
