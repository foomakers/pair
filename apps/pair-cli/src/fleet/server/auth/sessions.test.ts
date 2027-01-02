import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { openSession, sealToken } from './sessions'

// #892 T-2 / AC4. A session stops authorizing at the exact expiry instant.
const key = randomBytes(32)
const expires = new Date('2027-01-02T10:00:00Z')
const active = new Date(expires.getTime() - 1)
const user = { githubId: 42, login: 'octo' }
const token = 'test-oauth-token'

it('returns the hosted identity and token only before expiry', () => {
  const row = { ...user, expiresAt: expires, tokenEnc: sealToken(token, key) }
  expect(openSession(row, key, active)).toMatchObject({ ...user, token })
  expect(openSession(row, key, expires)).toBeUndefined()
})

// #892 T-2. Tokens require the configured key and authenticated ciphertext.
it('refuses both a different key and a modified token', () => {
  const tokenEnc = sealToken(token, key)
  const row = { ...user, expiresAt: expires, tokenEnc }
  expect(openSession(row, randomBytes(32), active)).toBeUndefined()
  tokenEnc[0] = tokenEnc[0]! ^ 1
  expect(openSession(row, key, active)).toBeUndefined()
})
