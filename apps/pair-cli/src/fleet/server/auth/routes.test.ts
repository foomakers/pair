import { expect, it } from 'vitest'
import { parseCallback } from './routes'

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
