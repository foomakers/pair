import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileSystemService, logger } from '@pair/content-ops'
import type { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, FLEET_TEST_DB } from '../../../test-utils/fleet-db'
import { FLEET_EXAMPLES } from '../../protocol'
import { hashCredential } from '../auth'
import { migrate, openDatabase } from '../db'
import { ingest } from '../ingest'
import { createFleetServer, routes } from '../server'
import { createSession, readSession } from './sessions'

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
const runPath = '/v1/repos/foomakers%2Fpair/runs/rnr_example:implement-878'
const logPath = '/v1/runs/rnr_example:implement-878/steps/review/log'
const dataPaths = [
  '/v1/runners',
  '/v1/repos/foomakers%2Fpair/overview?period=day',
  '/v1/repos/foomakers%2Fpair/runs',
  runPath,
  logPath + '?repo=foomakers%2Fpair',
]

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

function cookie(header: string) {
  expect(header).toMatch(/^__Host-/)
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) {
    expect(header.split(/;\s*/)).toContain(flag)
  }
  expect(header).not.toMatch(/domain=/i)
  return header.split(';')[0]!
}

// #892 T-3. Exercise the public HTTP routes and Postgres. Only GitHub is simulated.
describe.runIf(FLEET_TEST_DB)('Fleet operator access', () => {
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
    base = await listen(server)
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

  it.each(['exchange', 'profile'])(
    'PR1002-03 AC5 gives retry advice for a throttled %s',
    async stage => {
      if (stage === 'profile') {
        github.mockResolvedValueOnce(Response.json({ access_token: 'test-token' }))
      }
      vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
      const reset = 1_800_000_120
      github.mockResolvedValueOnce(
        stage === 'profile'
          ? new Response(null, {
              status: 403,
              headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
            })
          : new Response(null, { status: 429, headers: { 'retry-after': '120' } }),
      )
      const { pair, state } = await login()
      const response = await callback(pair, `code=test-code&state=${state}`)
      expect(response.status).toBe(429)
      expect(Number(response.headers.get('retry-after'))).toBe(120)
      const page = await response.text()
      expect(page).toMatch(/try again later/i)
      expect(page).not.toMatch(/approv|owner/i)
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
    expect((await browser(base + '/v1/me', { headers: { cookie: session } })).status).toBe(401)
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

  // #892 T-4. Use a nonempty hub so an unfiltered catalog cannot pass.
  describe('operator guard', () => {
    beforeAll(async () => {
      await db.query(
        "INSERT INTO runners (runner_id, credential_hash) VALUES ('rnr_example', $1)",
        [hashCredential('runner-token')],
      )
      const hello = FLEET_EXAMPLES['pair.fleet.v1.runner.hello']
      const log = FLEET_EXAMPLES['pair.fleet.v1.log.chunk']
      await ingest(db, {
        runnerId: 'rnr_example',
        receivedAt: new Date(),
        body: JSON.stringify([
          { ...hello, data: { ...hello.data, repos: ['foomakers/pair', 'foomakers/other'] } },
          FLEET_EXAMPLES['pair.fleet.v1.run.snapshot'],
          FLEET_EXAMPLES['pair.fleet.v1.telemetry.row'],
          { ...log, data: { ...log.data, captureId: log.id, text: 'private transcript' } },
        ]),
      })
    })

    async function session(now?: Date) {
      const id = await createSession(
        db,
        { githubId: 42, login: 'octo', token: 'test-token' },
        access,
        now,
      )
      return { cookie: '__Host-fleet-session=' + id }
    }

    const call = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
      browser(base + path, { method, headers, redirect: 'manual' })

    it.each(['/', '/run?repo=foomakers%2Fpair&key=r1:run'])(
      'AC1 redirects anonymous %s to sign-in',
      async path => {
        const response = await call(path)
        expect(response.status).toBe(302)
        expect(response.headers.get('location')).toBe('/auth/login')
      },
    )

    it.each([
      '/fleet-sw.js',
      '/_next/static/chunks/app.js',
      '/_next/static/css/app.css',
      '/v1/me',
      '/v1/repos',
      '/v1/admin/grants',
      ...dataPaths,
    ])('AC1 prevents anonymous reads of %s', async path => {
      expect((await call(path)).status).toBe(401)
    })

    it('AC1 requires a session for POST /v1/enroll-codes', async () => {
      expect((await call('/v1/enroll-codes', { origin: access.origin }, 'POST')).status).toBe(401)
    })

    it.each(['missing', 'expired'])(
      'PR1002-02 AC4 offers sign-in on logout when the session is %s',
      async state => {
        const cookie = state === 'expired' ? await session(new Date(0)) : {}
        const response = await call('/auth/logout', { ...cookie, origin: access.origin }, 'POST')
        expect(response.status).toBe(401)
        expect(response.headers.get('content-type')).toContain('text/html')
        expect(await response.text()).toContain('href="/auth/login"')
      },
    )

    it.each(['/auth/expired', '/auth/signed-out'])(
      'GET %s cannot change session cookies',
      async path => {
        expect((await call(path, await session())).headers.getSetCookie()).toEqual([])
      },
    )

    it('AC2 shows identity without credentials through the TLS proxy', async () => {
      github.mockResolvedValueOnce(Response.json({ id: 42, login: 'octo' }))
      const me = await call('/v1/me', { ...(await session()), 'x-forwarded-proto': 'https' })
      expect(me.status).toBe(200)
      expect(await me.json()).toEqual({ mode: 'hosted', githubId: 42, login: 'octo', admin: true })
      expect(new Request(...github.mock.calls[0]!).headers.get('authorization')).toBe(
        'Bearer test-token',
      )
    })

    it('AC2 returns an empty catalog without grants', async () => {
      github.mockResolvedValueOnce(Response.json({ id: 42, login: 'octo' }))
      const repos = await call('/v1/repos', await session())
      expect(repos.status).toBe(200)
      expect(await repos.json()).toMatchObject({
        protocol: 1,
        source: 'pair-hub',
        observedAt: expect.any(String),
        repos: [],
      })
    })

    it('AC2 serves the authenticated shell without checking GitHub per chunk', async () => {
      github.mockImplementation(async () => Response.json({ id: 42, login: 'octo' }))
      const headers = await session()
      const html = await (await call('/', headers)).text()
      const chunk = html.match(/src="(\/_next\/static\/[^"]+\.js)"/)?.[1]
      expect(chunk).toBeDefined()
      github.mockClear()
      expect((await call(chunk!, headers)).status).toBe(200)
      expect(github).not.toHaveBeenCalled()
    })

    it.each(dataPaths)('AC2 blocks direct reads without grants on %s', async path => {
      github.mockResolvedValueOnce(Response.json({ id: 42, login: 'octo' }))
      expect((await call(path, await session())).status).toBe(path === '/v1/runners' ? 403 : 404)
      expect(github).toHaveBeenCalledOnce()
    })

    describe('#893 repository grants', () => {
      let headers: { cookie: string }
      beforeEach(async () => {
        github.mockImplementation(async () => Response.json({ id: 42, login: 'octo' }))
        headers = await session()
        await db.query(`INSERT INTO grants
          SELECT id, repo, permission FROM users CROSS JOIN (VALUES
            ('foomakers/pair','view'), ('foomakers/other','transcript'),
            ('foomakers/unseen','view')
          ) AS rights(repo, permission) WHERE github_id=42`)
      })
      afterEach(async () => {
        await db.query('DELETE FROM grants')
      })

      it('requires an explicit grant on every registered repository route', () => {
        const table = routes({ db, access, now: () => new Date() })
        const scoped = table.filter(({ path }) =>
          /^\^\/v1\/(repos|runs)\//.test(path.source.replaceAll('\\/', '/')),
        )
        expect(scoped.length).toBeGreaterThanOrEqual(4)
        for (const route of scoped) {
          expect(route.grant, route.path.source).toMatch(
            /^(view|transcript|control|launch|approve)$/,
          )
        }
      })

      it('AC2 lists permissions only for observed repositories with view', async () => {
        const catalog = (await (await call('/v1/repos', headers)).json()) as {
          permissions: unknown
        }
        expect(catalog).toMatchObject({ repos: ['foomakers/pair'] })
        expect(catalog.permissions).toEqual({ 'foomakers/pair': ['view'] })
      })

      it.each(['overview?period=day', 'runs'])('AC1 permits %s with view', async path => {
        expect((await call('/v1/repos/foomakers%2Fpair/' + path, headers)).status).toBe(200)
      })

      it('AC1 shows run status and telemetry but withholds transcripts with view alone', async () => {
        const detail = await (await call(runPath, headers)).json()
        expect.soft(detail).toMatchObject({ run: { state: 'running', measuredTokens: 1440 } })
        expect(JSON.stringify(detail)).not.toContain('private transcript')
        expect((await call(logPath + '?repo=foomakers%2Fpair', headers)).status).toBe(403)
      })

      it('AC1 serves the transcript only when view and transcript share the same repo', async () => {
        await db.query(`INSERT INTO grants SELECT id, 'foomakers/pair', 'transcript'
          FROM users WHERE github_id=42`)
        const response = await call(logPath + '?repo=foomakers%2Fpair', headers)
        expect.soft(await response.json()).toMatchObject({ text: 'private transcript' })
        expect.soft((await call(logPath, headers)).status).toBe(404)
        await db.query(`DELETE FROM grants WHERE "grant"='view'`)
        expect((await call(logPath + '?repo=foomakers%2Fpair', headers)).status).toBe(404)
      })
    })

    describe('#893 T-4 grant administration', () => {
      const path = '/v1/admin/grants'
      const repo = 'foomakers/pair'
      const control = { githubId: 43, repo, grant: 'control' }
      const role = { githubId: 43, grant: 'admin' }
      let admin: { cookie: string }
      let member: { cookie: string }

      beforeEach(async () => {
        admin = await session()
        const id = await createSession(
          db,
          { githubId: 43, login: 'ada', token: 'ada-token' },
          access,
        )
        member = { cookie: '__Host-fleet-session=' + id }
        github.mockImplementation(async (...args) => {
          const ada = new Request(...args).headers.get('authorization') === 'Bearer ada-token'
          return Response.json(ada ? { id: 43, login: 'ada' } : { id: 42, login: 'octo' })
        })
      })

      function change(
        method: 'PUT' | 'DELETE',
        body: object,
        user = admin,
        origin: string = access.origin,
      ) {
        return browser(base + path, {
          method,
          headers: { ...user, origin, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      }

      async function settings(key: string) {
        const res = await call(path + '?repo=' + encodeURIComponent(key), admin)
        expect(res.status).toBe(200)
        return res.json()
      }

      it('AC6 discovers observed repos before the first view grant', async () => {
        expect(await (await call(path, admin)).json()).toMatchObject({
          repos: expect.arrayContaining([repo, 'foomakers/other']),
        })
        expect(await (await call('/v1/repos', admin)).json()).toMatchObject({ repos: [] })
      })

      it('denies ordinary users both grant data and changes', async () => {
        expect.soft(await (await call('/v1/me', member)).json()).toMatchObject({ admin: false })
        expect.soft((await call(path, member)).status).toBe(403)
        expect.soft((await change('PUT', role, member)).status).toBe(403)
        expect((await change('DELETE', control, member)).status).toBe(403)
      })

      it.each(['PUT', 'DELETE'] as const)('rejects cross-origin %s', async method => {
        expect((await change(method, control, admin, 'https://other.example')).status).toBe(403)
      })

      it.each([
        { githubId: 43, grant: 'view' },
        { ...control, grant: 'owner' },
        { ...role, repo },
        { ...control, githubId: '43' },
      ])('rejects malformed changes %j', async body => {
        expect((await change('PUT', body)).status).toBe(400)
      })

      it('requires an existing account', async () => {
        expect((await change('PUT', { ...control, githubId: 999 })).status).toBe(404)
        expect(await settings(repo)).toMatchObject({ users: expect.any(Array) })
      })

      it('AC5/6 audits each change once, newest first, scoped to the selected repo', async () => {
        const other = 'foomakers/archive'
        const target = { githubId: 43, login: 'ada', admin: false }
        const audit = {
          actor: 'octo',
          actorGithubId: 42,
          target: 'ada',
          targetGithubId: 43,
          at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        }
        expect((await change('PUT', { ...control, repo: other, grant: 'approve' })).ok).toBe(true)
        expect((await change('PUT', control)).ok).toBe(true)
        expect((await change('PUT', control)).ok).toBe(true)
        expect(await settings(repo)).toMatchObject({
          users: expect.arrayContaining([{ ...target, grants: ['control'] }]),
          audit: [{ ...audit, grant: 'control', op: 'grant' }],
        })
        expect((await change('DELETE', control)).ok).toBe(true)
        expect((await change('DELETE', control)).ok).toBe(true)
        expect(await settings(repo)).toMatchObject({
          users: expect.arrayContaining([{ ...target, grants: [] }]),
          audit: [
            { ...audit, grant: 'control', op: 'revoke' },
            { ...audit, grant: 'control', op: 'grant' },
          ],
        })
        expect(await settings(other)).toMatchObject({
          users: expect.arrayContaining([{ ...target, grants: ['approve'] }]),
          audit: [{ ...audit, grant: 'approve', op: 'grant' }],
        })
        expect((await change('DELETE', { ...control, repo: other, grant: 'approve' })).ok).toBe(
          true,
        )
        expect(await (await call(path, admin)).json()).toMatchObject({
          repos: expect.arrayContaining([other]),
        })
      })

      it('AC5 preserves audit identities after a rename and login reuse', async () => {
        const repo = 'foomakers/renamed'
        expect((await change('PUT', { ...control, repo })).ok).toBe(true)
        await createSession(db, { githubId: 43, login: 'grace', token: 'ada-token' }, access)
        await createSession(db, { githubId: 44, login: 'ada', token: 'new-token' }, access)
        expect(await settings(repo)).toMatchObject({
          audit: [{ actorGithubId: 42, targetGithubId: 43, grant: 'control', op: 'grant' }],
        })
      })

      it('keeps one admin when both attempt self-removal and records only successful changes', async () => {
        try {
          expect((await change('PUT', role)).ok).toBe(true)
          expect((await call(path, member)).status).toBe(200)
          const responses = await Promise.all([
            change('DELETE', { ...role, githubId: 42 }),
            change('DELETE', role, member),
          ])
          expect(responses.filter(r => r.ok)).toHaveLength(1)
          expect(responses.map(r => r.status)).toContain(409)
          const removed = responses[0].ok ? admin : member
          expect((await call(path, removed)).status).toBe(403)
          const audit = await db.query(
            `SELECT op FROM grant_audit WHERE "grant"='admin' ORDER BY at`,
          )
          expect(audit.rows).toEqual([{ op: 'grant' }, { op: 'revoke' }])
        } finally {
          await db.query('UPDATE users SET is_admin = (github_id = 42)')
        }
      })
    })

    it('AC2 does not grant enrollment rights on sign-in', async () => {
      github.mockResolvedValueOnce(Response.json({ id: 42, login: 'octo' }))
      const headers = { ...(await session()), origin: access.origin }
      expect((await call('/v1/enroll-codes', headers, 'POST')).status).toBe(403)
    })

    it('AC3 allows local access, preserving loopback and POST origin checks', async () => {
      const local = createFleetServer({ db })
      const url = await listen(local)
      try {
        const me = await browser(url + '/v1/me')
        expect.soft(await me.json()).toEqual({ mode: 'local', login: 'local' })
        expect.soft((await browser(url + '/v1/admin/grants')).status).toBe(403)
        expect
          .soft(await (await browser(url + logPath)).json())
          .toMatchObject({ text: 'private transcript' })
        const proxied = await browser(url + '/v1/me', { headers: { 'x-forwarded-proto': 'https' } })
        expect.soft(proxied.status).toBe(403)
        const post = (origin: string) =>
          browser(url + '/v1/enroll-codes', { method: 'POST', headers: { origin } })
        expect.soft((await post(access.origin)).status).toBe(403)
        expect((await post(url)).status).toBe(200)
      } finally {
        await new Promise(resolve => local.close(resolve))
      }
    })

    it('AC4 rejects an expired session before calling GitHub', async () => {
      expect((await call('/v1/repos', await session(new Date(0)))).status).toBe(401)
      expect(github).not.toHaveBeenCalled()
    })

    it('AC4 deletes a revoked session on the next API request', async () => {
      github.mockResolvedValueOnce(new Response(null, { status: 401 }))
      const headers = await session()
      expect((await call('/v1/repos', headers)).status).toBe(401)
      expect(
        await readSession(db, headers.cookie.split('=')[1]!, access.sessionKey),
      ).toBeUndefined()
    })

    it.each([
      [403, { 'retry-after': '75' }, '75'],
      [429, { 'retry-after': '90' }, '90'],
      [403, {}, '60'],
    ] as const)(
      'PR1002-03 forwards the retry delay on GitHub %i with %j',
      async (status, headers, delay) => {
        github.mockResolvedValueOnce(
          Response.json(
            { message: 'You have exceeded a secondary rate limit.' },
            { status, headers },
          ),
        )
        const operator = await session()
        const response = await call('/v1/me', operator)
        expect(response.status).toBe(429)
        expect(response.headers.get('retry-after')).toBe(delay)
        expect(
          await readSession(db, operator.cookie.split('=')[1]!, access.sessionKey),
        ).toBeDefined()
      },
    )

    it('fails closed without leaking provider errors and still permits logout', async () => {
      const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
      github.mockRejectedValue(new Error('test-token'))
      const headers = await session()
      const response = await call('/v1/me', headers)
      expect(response.status).toBe(503)
      expect(JSON.stringify(log.mock.calls) + (await response.text())).not.toContain('test-token')
      expect(
        (await call('/auth/logout', { ...headers, origin: access.origin }, 'POST')).status,
      ).toBe(303)
    })

    it.each([undefined, 'https://untrusted.example.org'])(
      'rejects POST origin %s',
      async origin => {
        const headers = { ...(await session()), ...(origin && { origin }) }
        expect((await call('/auth/logout', headers, 'POST')).status).toBe(403)
        expect((await call('/v1/enroll-codes', headers, 'POST')).status).toBe(403)
      },
    )

    it.each([
      ['POST', '/v1/events'],
      ['POST', '/v1/enroll'],
      ['DELETE', '/v1/runners/self'],
      ['GET', '/v1/requests'],
    ] as const)('a session cannot authorize runner %s %s', async (method, path) => {
      expect((await call(path, await session(), method)).status).toBe(401)
      expect(github).not.toHaveBeenCalled()
    })

    it('keeps health public and runner credentials separate', async () => {
      const runner = { authorization: 'Bearer runner-token' }
      expect((await call('/health')).status).toBe(200)
      expect((await call('/v1/requests', runner)).status).toBe(204)
      expect((await call('/v1/repos', runner)).status).toBe(401)
    })
  })
})
