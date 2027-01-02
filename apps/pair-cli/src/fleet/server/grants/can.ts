import type { Operator } from '../http'

export type Grant = 'view' | 'transcript' | 'control' | 'launch' | 'approve'

export interface GrantRow {
  readonly githubId: number
  readonly repoKey: string
  readonly grant: Grant
}

const localGrants: readonly Grant[] = ['view', 'transcript', 'control', 'launch']

export function grantPolicy(rows: readonly GrantRow[]) {
  function can(operator: Operator, repoKey: string, grant: Grant): boolean {
    if (operator.mode === 'local') return localGrants.includes(grant)
    return rows.some(
      row => row.githubId === operator.githubId && row.repoKey === repoKey && row.grant === grant,
    )
  }

  function allowedRepos(operator: Operator, observedKeys: readonly string[]): string[] {
    return observedKeys.filter(repoKey => can(operator, repoKey, 'view'))
  }

  return { can, allowedRepos }
}
