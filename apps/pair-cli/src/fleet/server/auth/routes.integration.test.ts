import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileSystemService, logger } from '@pair/content-ops'
import type { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, FLEET_TEST_DB } from '../../../test-utils/fleet-db'
import { migrate, openDatabase } from '../db'
import { createFleetServer } from '../server'
import { readSession } from './sessions'

const access = {
  mode: 'hosted',
  origin: 'https://hub.example.org',
  clientId: 'fleet-client',
  clientSecret: 'test-secret',
  sessionKey: randomBytes(32),
  hours: 8,
} as const
const browser = fetch
const github = vi.fn<typeof fetch>()

function cookie(header: string) {
  expect(header).toMatch(/^__Host-/)
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) {
    expect(header.split(/;\s*/)).toContain(flag)
  }
  expect(header).not.toMatch(/domain=/i)
  return header.split(';')[0]!
}

// #892 T-3. Exercise the public HTTP routes and Postgres. Only GitHub is simulated.
describe.runIf(FLEET_TEST_DB)('hosted Fleet OAuth', () => {
  let db: Pool
  let drop: () => Promise<void>
  let server: Server
  let base: string

  beforeAll(async () => {
    const created = await createTestDatabase()
    drop = created.drop
    db = openDatabase(created.url)
    await migrate(db, fileSystemService)
    server = createFleetServer({ db, access })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise(resolve => server.close(resolve))
    await db.end()
    await drop()
  })
  beforeEach(() => {
    vi.stubGlobal('fetch', github.mockReset())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function login() {
    const response = await browser(base + '/auth/login', { redirect: 'manual' })
    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location')!)
    const header = response.headers.get('set-cookie')!
    return { location, header, state: location.searchParams.get('state')!, pair: cookie(header) }
  }

  function callback(pair: string, query: string) {
    return browser(base + '/auth/callback?' + query, {
      redirect: 'manual',
      headers: { cookie: pair },
    })
  }

  it('AC1 requests only read:user and binds each login to a fresh short-lived state', async () => {
    const { location, header, state, pair } = await login()
    expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize')
    expect(location.searchParams.get('client_id')).toBe(access.clientId)
    expect(location.searchParams.get('redirect_uri')).toBe(access.origin + '/auth/callback')
    expect(location.searchParams.getAll('scope')).toEqual(['read:user'])
    expect(location.href).not.toContain(access.clientSecret)
    expect(state).toBeTruthy()
    expect(pair.split('=')[1]).toBe(state)
    expect(header).toMatch(/Max-Age=[1-9]\d*/i)
    expect((await login()).state).not.toBe(state)
  })

  it('AC1 rejects a mismatched state before exchanging the code', async () => {
    const { pair } = await login()
    const response = await callback(pair, 'code=test-code&state=wrong')
    expect(response.status).toBe(400)
    expect(github).not.toHaveBeenCalled()
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
  })

  it.each(['access_denied', 'restricted profile'])(
    'AC5 explains how to get approval on %s',
    async reason => {
      if (reason === 'restricted profile') {
        github
          .mockResolvedValueOnce(Response.json({ access_token: 'test-token', scope: 'read:user' }))
          .mockResolvedValueOnce(Response.json({ message: 'test-secret' }, { status: 403 }))
      }
      const { pair, state } = await login()
      const query =
        reason === 'access_denied'
          ? 'error=access_denied&error_description=test-secret'
          : 'code=test-code'
      const response = await callback(pair, `state=${state}&${query}`)
      expect(response.status).toBe(403)
      expect(response.headers.getSetCookie()).toEqual([expect.stringContaining('Max-Age=0')])
      expect(response.headers.get('content-type')).toContain('text/html')
      const page = await response.text()
      expect(page).toMatch(/organization/i)
      expect(page).toMatch(/admin|owner/i)
      expect(page).toMatch(/approv|allow/i)
      expect(page).toContain('/auth/login')
      expect(page).not.toContain(access.clientSecret)
      expect(github).toHaveBeenCalledTimes(reason === 'access_denied' ? 0 : 2)
    },
  )

  it('AC2 exchanges the code at GitHub and AC4 revokes the session only on same-origin POST', async () => {
    github
      .mockResolvedValueOnce(Response.json({ access_token: 'test-token', scope: 'read:user' }))
      .mockResolvedValueOnce(Response.json({ id: 42, login: 'octo' }))
    const { pair, state } = await login()
    const response = await callback(pair, `code=test-code&state=${state}`)
    expect([302, 303]).toContain(response.status)
    expect(response.headers.get('location')).toBe('/')
    const [exchange, profile] = github.mock.calls.map(args => new Request(...args))
    expect(exchange!.url).toBe('https://github.com/login/oauth/access_token')
    expect(exchange!.method).toBe('POST')
    expect(exchange!.redirect).not.toBe('follow')
    const body = await exchange!.text()
    for (const value of [access.clientId, access.clientSecret, 'test-code'])
      expect(body).toContain(value)
    expect(profile!.url).toBe('https://api.github.com/user')
    expect(profile!.method).toBe('GET')
    expect(profile!.redirect).not.toBe('follow')
    expect(profile!.headers.get('authorization')).toBe('Bearer test-token')

    const cookies = response.headers.getSetCookie()
    const stateName = pair.split('=')[0] + '='
    expect(cookies.find(value => value.startsWith(stateName))).toContain('Max-Age=0')
    const session = cookie(cookies.find(value => !value.startsWith(stateName))!)
    const read = () => readSession(db, session.split('=')[1]!, access.sessionKey)
    expect(await read()).toMatchObject({ githubId: 42, login: 'octo', token: 'test-token' })
    const logout = (origin: string) =>
      browser(base + '/auth/logout', {
        method: 'POST',
        headers: { cookie: session, origin },
        redirect: 'manual',
      })
    expect((await logout('https://untrusted.example.org')).status).toBe(403)
    expect(await read()).toBeDefined()
    const signedOut = await logout(access.origin)
    expect(signedOut.status).toBeLessThan(400)
    expect(signedOut.headers.get('set-cookie')).toContain(session.split('=')[0] + '=;')
    expect(signedOut.headers.get('set-cookie')).toContain('Max-Age=0')
    expect(await read()).toBeUndefined()
  })

  it('keeps GitHub failure details and credentials out of logs and responses', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    github.mockRejectedValueOnce(new Error('test-secret test-code test-token'))
    const { pair, state } = await login()
    const response = await callback(pair, `state=${state}&code=test-code`)
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(JSON.stringify(log.mock.calls) + (await response.text())).not.toMatch(
      /test-secret|test-code|test-token/,
    )
  })
})
