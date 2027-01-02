import type { IncomingMessage } from 'node:http'
import type { Pool } from 'pg'
import type { ServerAccess } from '../config'
import { Refusal, type Operator, type Route } from '../http'
import { requireLocal } from '../read-api'
import { githubIdentity, GitHubRateLimit } from './github'
import { sessionId } from './routes'
import { readSession, revokeSession } from './sessions'

function checkOrigin(request: IncomingMessage, access: ServerAccess): void {
  if (request.method === 'GET') return
  const { origin, host } = request.headers
  // The local enrollment CLI sends no Origin.
  if (access.mode === 'local' && origin === undefined) return
  if (origin !== (access.mode === 'hosted' ? access.origin : `http://${host}`)) {
    throw new Refusal(403, { error: 'forbidden' })
  }
}

export async function requireUser(
  request: IncomingMessage,
  route: Route,
  { db, access, now }: { db: Pool; access: ServerAccess; now: () => Date },
): Promise<Operator | undefined> {
  if (access.mode === 'local') requireLocal(request)
  checkOrigin(request, access)
  if (access.mode === 'local') return { mode: 'local', login: 'local' }

  const id = sessionId(request)
  if (!id) return
  const session = await readSession(db, id, access.sessionKey, now())
  if (!session) return
  // Logout must still work during an outage. Assets carry no operator data.
  if (route.access === 'session') {
    return { mode: 'hosted', githubId: session.githubId, login: session.login }
  }
  const user = await githubIdentity(session.token).catch(error => {
    if (error instanceof GitHubRateLimit) {
      throw new Refusal(429, { error: 'rate-limited' }, { 'retry-after': String(error.retryAfter) })
    }
    throw new Refusal(503, { error: 'unavailable' })
  })
  if (!user || user.githubId !== session.githubId) {
    await revokeSession(db, id)
    return
  }
  // Until #893 supplies grants, identity alone cannot authorize data access.
  if (route.access !== 'identity') throw new Refusal(403, { error: 'forbidden' })
  return { mode: 'hosted', ...user }
}
