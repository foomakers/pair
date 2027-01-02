import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Pool } from 'pg'
import type { HostedAccess } from '../config'
import { queryOf, type Reply, type Route } from '../http'
import { authorizeUrl, exchangeCode, GitHubDenied, githubIdentity } from './github'
import { createSession, revokeSession } from './sessions'

const STATE = '__Host-fleet-state'
const SESSION = '__Host-fleet-session'

function cookie(name: string, value = '', seconds = 0): string {
  return `${name}=${value}; Max-Age=${seconds}; Path=/; Secure; HttpOnly; SameSite=Lax`
}

function readCookie(request: IncomingMessage, name: string): string | undefined {
  return request.headers.cookie
    ?.split(/;\s*/)
    .find(pair => pair.startsWith(name + '='))
    ?.slice(name.length + 1)
}

export function sessionId(request: IncomingMessage): string | undefined {
  return readCookie(request, SESSION)
}

function redirect(location: string, cookies: string[], status = 302): Reply {
  return {
    status,
    headers: { location, 'set-cookie': cookies, 'referrer-policy': 'no-referrer' },
    body: {},
  }
}

function login(access: HostedAccess): Reply {
  const state = randomBytes(32).toString('base64url')
  return redirect(authorizeUrl(access, state), [cookie(STATE, state, 600)])
}

export function parseCallback(query: URLSearchParams, state: string | undefined) {
  const states = query.getAll('state')
  if (!state || states.length !== 1 || states[0] !== state) return { kind: 'invalid' } as const
  if (query.get('error') === 'access_denied') return { kind: 'denied' } as const
  const codes = query.getAll('code')
  if (query.has('error') || codes.length !== 1 || !codes[0]) return { kind: 'invalid' } as const
  return { kind: 'code', code: codes[0] } as const
}

const messages = {
  invalid: 'This sign-in request is invalid or has expired. Start again to continue.',
  denied:
    'GitHub denied access. If your organization restricts OAuth apps, ask an organization owner to approve the Fleet OAuth app, then try again.',
  unavailable: 'Fleet could not complete sign-in. Try again later.',
  expired: 'Your session has expired. Sign in again to continue.',
  signedOut: 'You have signed out of Fleet.',
}

function signIn(status: number, reason: keyof typeof messages): Reply {
  const callback = reason !== 'signedOut' && reason !== 'expired'
  return {
    status,
    headers: { ...(callback && { 'set-cookie': cookie(STATE) }), 'referrer-policy': 'no-referrer' },
    contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8">
      <title>Sign in to Fleet</title></head><body><main><h1>Sign in to Fleet</h1>
      <p>${messages[reason]}</p><a href="/auth/login">Sign in with GitHub</a></main></body></html>`,
  }
}

export function authRoutes(db: Pool, access: HostedAccess, now: () => Date): readonly Route[] {
  async function callback(request: IncomingMessage): Promise<Reply> {
    const result = parseCallback(queryOf(request), readCookie(request, STATE))
    if (result.kind === 'invalid') return signIn(400, 'invalid')
    if (result.kind === 'denied') return signIn(403, 'denied')
    try {
      const token = await exchangeCode(access, result.code)
      const user = await githubIdentity(token)
      if (!user) return signIn(401, 'invalid')
      const id = await createSession(db, { ...user, token }, access, now())
      return redirect('/', [cookie(STATE), cookie(SESSION, id, access.hours * 3600)])
    } catch (error) {
      // Never forward provider errors or credentials to the request logger.
      return error instanceof GitHubDenied ? signIn(403, 'denied') : signIn(503, 'unavailable')
    }
  }

  async function logout(request: IncomingMessage): Promise<Reply> {
    const id = sessionId(request)
    if (id) await revokeSession(db, id)
    return redirect('/auth/signed-out', [cookie(SESSION)], 303)
  }

  return [
    { method: 'GET', access: 'public', path: /^\/auth\/login$/, handle: async () => login(access) },
    { method: 'GET', access: 'public', path: /^\/auth\/callback$/, handle: callback },
    { method: 'POST', access: 'session', path: /^\/auth\/logout$/, handle: logout },
    {
      method: 'GET',
      access: 'public',
      path: /^\/auth\/signed-out$/,
      handle: async () => signIn(200, 'signedOut'),
    },
    {
      method: 'GET',
      access: 'public',
      path: /^\/auth\/expired$/,
      handle: async () => signIn(401, 'expired'),
    },
  ]
}
