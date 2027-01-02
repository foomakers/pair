import type { HostedAccess } from '../config'

export class GitHubDenied extends Error {}

export class GitHubRateLimit extends Error {
  constructor(readonly retryAfter: number) {
    super('GitHub rate limit')
  }
}

function retrySeconds(headers: Headers, exhausted: boolean) {
  const retry = Number(headers.get('retry-after'))
  const reset = exhausted ? Number(headers.get('x-ratelimit-reset')) - Date.now() / 1000 : 0
  const delay = Math.ceil(Math.max(retry || 0, reset || 0))
  return Number.isSafeInteger(delay) && delay > 0 ? delay : 60
}

async function checkAccess(response: Response) {
  const { status, headers } = response
  if (status !== 403 && status !== 429) return
  const exhausted = headers.get('x-ratelimit-remaining') === '0'
  if (status === 403 && !exhausted && !headers.has('retry-after')) {
    if (!/rate limit/i.test(await response.text())) throw new GitHubDenied()
  }
  throw new GitHubRateLimit(retrySeconds(headers, exhausted))
}

function client(access: HostedAccess) {
  return { client_id: access.clientId, redirect_uri: access.origin + '/auth/callback' }
}

export function authorizeUrl(access: HostedAccess, state: string): string {
  const query = new URLSearchParams({ ...client(access), state, scope: 'read:user' })
  return 'https://github.com/login/oauth/authorize?' + query
}

export async function exchangeCode(access: HostedAccess, code: string): Promise<string> {
  const response = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: new URLSearchParams({ ...client(access), client_secret: access.clientSecret, code }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  await checkAccess(response)
  const { access_token: token, error } = (await response.json()) as Record<string, unknown>
  if (error === 'access_denied') throw new GitHubDenied()
  if (!response.ok || error || typeof token !== 'string' || !token.trim()) {
    throw new Error('GitHub token exchange failed')
  }
  return token
}

/** Only a 401 confirms the token is no longer valid. */
export async function githubIdentity(token: string) {
  const response = await fetch('https://api.github.com/user', {
    headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  if (response.status === 401) return undefined
  await checkAccess(response)
  if (!response.ok) throw new Error('GitHub profile unavailable')
  const { id, login } = (await response.json()) as Record<string, unknown>
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof login !== 'string' ||
    !login.trim()
  ) {
    throw new Error('Invalid GitHub profile')
  }
  return { githubId: id, login }
}
