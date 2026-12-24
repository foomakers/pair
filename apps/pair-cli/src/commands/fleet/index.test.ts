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
