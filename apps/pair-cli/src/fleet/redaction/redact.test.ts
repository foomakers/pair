import { describe, expect, it } from 'vitest'
import { redact } from './redact'

// #879 text boundaries
describe('redact', () => {
  it('decodes invalid UTF-8 using replacement characters before redacting', () => {
    const input = Buffer.concat([Buffer.from([0xff]), Buffer.from(' ghp_Example123')])
    expect(redact(input)).toBe('\ufffd [REDACTED:github-token]')
  })

  it('keeps text at the 64 KiB UTF-8 limit', () => {
    const text = 'é'.repeat(32 * 1024)
    expect(redact(text)).toBe(text)
  })

  it('truncates before an incomplete line so a partial credential cannot escape', () => {
    const prefix = 'é'.repeat(32 * 1024 - 2)
    expect(redact(`${prefix}\nghp_Example123`)).toBe(`${prefix}\n[TRUNCATED]`)
  })

  // #879 AC3
  it.each([
    [
      'ghp_Example123 demo-1 demo-2',
      '[REDACTED:github-token] [REDACTED:project-id] [REDACTED:project-id]',
    ],
    ['no project ID here', 'no project ID here'],
  ])('redacts project patterns after built-ins in %s', (input, expected) => {
    const patterns = [{ name: 'project-id', regex: /ghp_Example123|demo-\d+/g }]
    expect(redact(input, patterns)).toBe(expected)
  })

  // #879 AC3 / R909-01
  it.each([
    [
      'built-in and project rules',
      'before ghp_Example123:demo-42 after',
      [/ghp_Example123:demo-\d+/g],
      'before [REDACTED:github-token] after',
    ],
    [
      'project rules',
      'before demo-42:private-end after',
      [/42:private-end/g, /demo-\d+/g],
      'before [REDACTED:project-0] after',
    ],
  ])('redacts the full span of overlapping %s', (_rules, input, regexes, expected) => {
    const patterns = regexes.map((regex, index) => ({ name: `project-${index}`, regex }))
    expect(redact(input, patterns)).toBe(expected)
  })

  // #879 AC3 and 64 KiB boundary
  it('omits oversized text that could expose a partial multiline project match', () => {
    const input = `${'x'.repeat(64 * 1024 - 7)}\nPINK\nBLUE`
    const patterns = [{ name: 'project-id', regex: /PINK\nBLUE/g }]
    const result = redact(input, patterns)
    expect(result.length).toBe('[TRUNCATED]'.length)
    expect(result).toBe('[TRUNCATED]')
  })
})
