import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Pool } from 'pg'
import type { HostedAccess } from '../config'
import { queryOf, type Reply, type Route } from '../http'
import { authorizeUrl, exchangeCode, GitHubDenied, githubIdentity, GitHubRateLimit } from './github'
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
  limited: 'GitHub has temporarily limited requests. Try again later.',
  expired: 'Your session has expired. Sign in again to continue.',
  signedOut: 'You have signed out of Fleet.',
}

function signIn(status: number, reason: keyof typeof messages, retryAfter?: number): Reply {
  const callback = reason !== 'signedOut' && reason !== 'expired'
  return {
    status,
    headers: {
      ...(callback && { 'set-cookie': cookie(STATE) }),
      ...(retryAfter && { 'retry-after': String(retryAfter) }),
      'referrer-policy': 'no-referrer',
    },
    contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Sign in to Fleet · pair</title>
      <style>
        body { margin:0; min-height:100vh; display:grid; place-items:center;
          background:#f8f8f9; color:#0a0d14; font:1rem/1.6 "Plus Jakarta Sans",system-ui,sans-serif }
        main { margin:1rem; max-width:22rem; padding:clamp(1.5rem,6vw,3rem);
          background:white; border:1px solid #e6e7e9; border-radius:1rem }
        strong { display:flex; align-items:center; gap:.5rem; font-size:1.5rem; letter-spacing:-.05em }
        strong::before { content:""; width:.4rem; height:1.1rem; border-radius:1rem;
          margin-right:.65rem; background:#0062ff; box-shadow:.65rem 0 #00d1ff }
        h1 { margin:1.75rem 0 .75rem; font-size:2rem; line-height:1.2; letter-spacing:-.04em }
        p { color:#4b5563; margin:0 0 2rem }
        a { display:block; padding:.75rem; border-radius:.5rem; text-align:center;
          text-decoration:none; font-weight:600; background:#0062ff; color:white }
        a:hover { background:#004dcc }
        a:focus-visible { outline:3px solid #0a0d14; outline-offset:4px }
      </style></head><body><main>
      <strong>pair</strong><h1>Sign in to Fleet</h1>
      <p>${messages[reason]}</p><a href="/auth/login">Sign in with GitHub</a></main></body></html>`,
  }
}

export function expiredSession(): Reply {
  return signIn(401, 'expired')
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
      if (error instanceof GitHubRateLimit) return signIn(429, 'limited', error.retryAfter)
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
      handle: async () => expiredSession(),
    },
  ]
}
