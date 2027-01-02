import type { Pool } from 'pg'
import { FLEET_REPO_PATTERN } from '../../protocol/schemas'
import { queryOf, readBody, Refusal, type Operator, type Reply, type Route } from '../http'
import { GRANTS } from './can'
import { account, changeGrant, repoKeys, settings, type Change } from './store'

export async function identity(db: Pool, user: Operator): Promise<Reply> {
  if (user.mode === 'local') return { status: 200, body: user }
  const admin = (await account(db, user.githubId))?.admin ?? false
  return { status: 200, body: { ...user, admin } }
}

function repoKey(value: unknown) {
  if (typeof value !== 'string' || !new RegExp(FLEET_REPO_PATTERN).test(value)) {
    throw new Refusal(400, { error: 'invalid-repo' })
  }
  return value
}

function parseChange(body: string): Change {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    throw new Refusal(400, { error: 'invalid-json' })
  }
  if (!value || typeof value !== 'object') throw new Refusal(400, { error: 'invalid-grant' })
  const { githubId, grant, repo } = value as Record<string, unknown>
  if (typeof githubId !== 'number' || !Number.isSafeInteger(githubId) || githubId <= 0) {
    throw new Refusal(400, { error: 'invalid-user' })
  }
  if (grant === 'admin' && repo === undefined) return { githubId, grant, repo: null }
  const permission = GRANTS.find(name => name === grant)
  if (!permission) throw new Refusal(400, { error: 'invalid-grant' })
  return { githubId, grant: permission, repo: repoKey(repo) }
}

export function grantRoutes(db: Pool): readonly Route[] {
  return (['GET', 'PUT', 'DELETE'] as const).map(method => ({
    method,
    path: /^\/v1\/admin\/grants$/,
    access: 'identity',
    handle: async request => {
      const user = request.user!
      if (user.mode !== 'hosted' || !(await account(db, user.githubId))?.admin) {
        throw new Refusal(403, { error: 'forbidden' })
      }
      if (method === 'GET') {
        const repo = queryOf(request).get('repo')
        const body =
          repo === null ? { repos: await repoKeys(db, 'admin') } : await settings(db, repoKey(repo))
        return { status: 200, body }
      }
      const change = parseChange(await readBody(request, 4096))
      await changeGrant(db, user.githubId, change, method === 'PUT')
      return { status: 200, body: {} }
    },
  }))
}
