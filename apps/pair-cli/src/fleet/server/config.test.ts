import { expect, it } from 'vitest'
import { serverAccess } from './config'

// #892 T-1 / AC3. Hosted configuration must fail closed without leaking inputs.
const env = {
  PAIR_FLEET_ORIGIN: 'https://fleet.example.com',
  PAIR_FLEET_CLIENT_ID: 'client',
  PAIR_FLEET_CLIENT_SECRET: 'secret',
  PAIR_FLEET_SESSION_KEY: '01'.repeat(32),
}

it('defaults to local and refuses non-loopback binds or unknown modes', () => {
  expect(serverAccess({}, env)).toEqual({ mode: 'local' })
  expect(() => serverAccess({ host: '0.0.0.0' }, env)).toThrow(/127\.0\.0\.1/)
  expect(() => serverAccess({ mode: 'host' }, env)).toThrow(/--mode/)
})

it.each([
  ...Object.keys(env).map(key => [key, ''] as const),
  ['PAIR_FLEET_SESSION_KEY', 'secret'],
  ['PAIR_FLEET_ORIGIN', 'http://fleet.example.com'],
  ['PAIR_FLEET_SESSION_HOURS', '0'],
] as const)('refuses invalid %s', (key, value) => {
  expect(() => serverAccess({ mode: 'hosted' }, { ...env, [key]: value })).toThrow(
    new RegExp('^Invalid or missing ' + key + '$'),
  )
})

it.each([
  [undefined, 8],
  ['2', 2],
] as const)('sets session hours from %s', (hours, expected) => {
  expect(
    serverAccess({ mode: 'hosted' }, { ...env, PAIR_FLEET_SESSION_HOURS: hours }),
  ).toMatchObject({ mode: 'hosted', hours: expected })
})
