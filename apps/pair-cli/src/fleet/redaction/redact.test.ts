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
})
