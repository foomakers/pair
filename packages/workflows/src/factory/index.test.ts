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
