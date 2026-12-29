import { describe, expect, it } from 'vitest'
import { parseFleetCommand } from './index'

// #882 AC: `fleet server --db <url> [--port 4790] [--retention-days 30]`
describe('parseFleetCommand', () => {
  it('applies defaults', () => {
    expect(parseFleetCommand({ db: 'postgres://h/d' }, ['server'])).toMatchObject({
      command: 'fleet',
      action: 'server',
      db: 'postgres://h/d',
      port: 4790,
      retentionDays: 30,
    })
  })

  it('accepts explicit port 0 and retention', () => {
    expect(
      parseFleetCommand({ db: 'postgres://h/d', port: '0', retentionDays: '7' }, ['server']),
    ).toMatchObject({ port: 0, retentionDays: 7 })
  })

  it.each([
    ['missing --db', {}, ['server'], /--db/],
    ['unknown action', { db: 'postgres://h/d' }, ['bogus'], /bogus|action/],
    ['non-numeric port', { db: 'x', port: 'abc' }, ['server'], /--port/],
    ['port above 65535', { db: 'x', port: '65536' }, ['server'], /--port/],
    ['negative port', { db: 'x', port: '-1' }, ['server'], /--port/],
    ['zero retention', { db: 'x', retentionDays: '0' }, ['server'], /--retention-days/],
    ['fractional retention', { db: 'x', retentionDays: '1.5' }, ['server'], /--retention-days/],
    ['non-numeric retention', { db: 'x', retentionDays: 'x' }, ['server'], /--retention-days/],
  ])('rejects %s', (_n, options, args, msg) => {
    expect(() => parseFleetCommand(options, args)).toThrow(msg)
  })
})

// #883 T-2: `fleet code` and `fleet connect --hub <url> --code <c>`; HTTPS unless loopback (AC6)
describe('parseFleetCommand: enrollment', () => {
  const connect = (hub?: string, code: string | undefined = 'ABCD2345') =>
    parseFleetCommand({ ...(hub && { hub }), ...(code && { code }) }, ['connect'])

  it('code asks the local hub on the default port', () => {
    expect(parseFleetCommand({}, ['code'])).toEqual({
      command: 'fleet',
      action: 'code',
      port: 4790,
    })
  })

  it.each([
    ['https://fleet.example.com/', 'https://fleet.example.com'],
    ['https://example.com/fleet/', 'https://example.com/fleet'],
    ['http://127.0.0.1:4790', 'http://127.0.0.1:4790'],
    ['http://localhost:4790', 'http://localhost:4790'],
    ['http://[::1]:4790', 'http://[::1]:4790'],
  ])('connect accepts %s', (hub, normalized) => {
    expect(connect(hub)).toEqual({
      command: 'fleet',
      action: 'connect',
      hub: normalized,
      code: 'ABCD2345',
    })
  })

  it.each([
    ['http to a remote host', 'http://fleet.example.com', /HTTPS/],
    ['http to a host that starts like loopback', 'http://127.0.0.1.example.com', /HTTPS/],
    ['another protocol', 'ftp://127.0.0.1', /--hub/],
    ['a malformed URL', 'fleet.example.com', /--hub/],
    ['a URL with credentials', 'https://user:pass@fleet.example.com', /--hub/],
    ['a URL with a query', 'https://fleet.example.com/?a=1', /--hub/],
    ['a missing URL', undefined, /--hub/],
  ])('connect rejects %s', (_n, hub, message) => {
    expect(() => connect(hub)).toThrow(message)
  })

  it('connect requires a code', () => {
    expect(() => connect('https://fleet.example.com', '')).toThrow(/--code/)
  })
})

// #884 AC6: `fleet start --repo <path>` (default: current repository)
describe('parseFleetCommand: start', () => {
  it.each([
    [undefined, '.'],
    ['../pair', '../pair'],
  ])('--repo %s follows %s', (repo, followed) => {
    expect(parseFleetCommand({ ...(repo && { repo }) }, ['start'])).toEqual({
      command: 'fleet',
      action: 'start',
      repo: followed,
    })
  })
})

// #884 AC4, AC5
describe('parseFleetCommand: stop and status', () => {
  it.each([
    ['stop', {}, { action: 'stop' }],
    ['status', {}, { action: 'status', json: false }],
    ['status', { json: true }, { action: 'status', json: true }],
  ])('parses %s %o', (action, options, expected) => {
    expect(parseFleetCommand(options, [action])).toEqual({ command: 'fleet', ...expected })
  })
})
