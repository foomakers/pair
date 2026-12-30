import { describe, expect, it } from 'vitest'
import * as workflows from '..'

const parse = (text: string) => workflows.parseFactory(text, 'factory.yaml')
const fixture = 'lines:\n  delivery:\n    workflow: quick\n    on: manual\n'

describe('factory definition (#920 AC1, AC2)', () => {
  it('parses named lines in declaration order', () => {
    const result = parse(fixture + '  nightly: { workflow: quick, on: schedule }\n')
    expect(result.errors).toEqual([])
    expect(Object.keys(result.factory?.lines ?? {})).toEqual(['delivery', 'nightly'])
  })

  it('parses five-field schedules with an optional zone and start delay (#928 AC7)', () => {
    const result = parse(
      'lines:\n  nightly:\n    workflow: quick\n    on: schedule\n' +
        '    cron: "0 1 * * MON-FRI"\n    timezone: America/New_York\n    max-delay-minutes: 20\n',
    )
    expect(result.errors).toEqual([])
    expect(result.factory?.lines.nightly).toMatchObject({
      cron: '0 1 * * MON-FRI',
      timezone: 'America/New_York',
      'max-delay-minutes': 20,
    })
  })

  it.each([
    ['duplicate line', fixture + '  delivery: { workflow: quick, on: manual }\n', 5, /unique/i],
    ['unknown key', fixture + '    retries: 1\n', 5, /retries/],
    ['unknown start rule', fixture.replace('manual', 'event'), 4, /event/],
    ['anchor', fixture.replace('quick', '&alias quick'), 3, /anchor/],
    ['maximum below one', 'maximum: 0\n' + fixture, 1, /minimum|below|least/],
    ['empty AND', 'criteria: { and: [] }\n' + fixture, 1, /empty|at least/],
  ])('locates %s', (_case, source, line, problem) => {
    expect(parse(source).errors).toContainEqual(
      expect.objectContaining({
        file: 'factory.yaml',
        line,
        problem: expect.stringMatching(problem),
      }),
    )
  })
})

describe('factory schedule diagnostics (#928 AC7)', () => {
  const scheduled = 'lines:\n  nightly:\n    workflow: quick\n    on: schedule\n'

  it.each([
    ['six fields', '    cron: "0 0 1 * * *"\n', 5, /five/],
    ['invalid field', '    cron: "70 1 * * *"\n', 5, /invalid cron/i],
    ['impossible date', '    cron: "0 1 30 2 *"\n', 5, /invalid cron/i],
    ['invalid zone', '    cron: "0 1 * * *"\n    timezone: Mars/Olympus\n', 6, /invalid timezone/i],
    ['offset zone', '    cron: "0 1 * * *"\n    timezone: "+05:00"\n', 6, /invalid timezone/i],
    [
      'delay below one',
      '    cron: "0 1 * * *"\n    max-delay-minutes: 0\n',
      6,
      /minimum|below|least/,
    ],
    ['zone without a cron', '    timezone: America/New_York\n', 5, /requires.*cron/i],
  ])('locates %s', (_case, source, line, problem) => {
    expect(parse(scheduled + source).errors).toContainEqual(
      expect.objectContaining({
        file: 'factory.yaml',
        line,
        problem: expect.stringMatching(problem),
      }),
    )
  })
})
