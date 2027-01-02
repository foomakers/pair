// @vitest-environment jsdom
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { Pool } from 'pg'
import { expect, it } from 'vitest'
import { axe } from 'vitest-axe'
import { authRoutes, parseCallback } from './routes'

// #892 T-3 / AC1, AC5. Only a callback bound to the login may report an org denial.
it.each([
  ['code=c', undefined, 'invalid'],
  ['state=s&code=c', undefined, 'invalid'],
  ['state=other&error=access_denied', 's', 'invalid'],
  ['state=s', 's', 'invalid'],
  ['state=s&error=access_denied', 's', 'denied'],
] as const)('classifies %s with cookie %s as %s', (query, state, kind) => {
  expect(parseCallback(new URLSearchParams(query), state).kind).toBe(kind)
})

// #892 T-5 / AC4. Exercise the public sign-in page without a session or GitHub.
it('offers an accessible way back to GitHub after expiry', async () => {
  const routes = authRoutes(
    new Pool(),
    {
      mode: 'hosted',
      origin: 'https://hub.example.org',
      clientId: 'client',
      clientSecret: 'test-secret',
      sessionKey: Buffer.alloc(32),
      hours: 8,
    },
    () => new Date(),
  )
  const expired = routes.find(route => route.path.test('/auth/expired'))!
  const request = new IncomingMessage(new Socket())
  const response = await expired.handle(request, [], new AbortController().signal)
  expect(response.status).toBe(401)
  const page = String(response.body)
  expect(page).toMatch(/session.*expired/i)
  expect(page).toContain('href="/auth/login"')
  expect(page).toMatch(/sign in with GitHub/i)
  expect((await axe(page)).violations).toEqual([])
})
