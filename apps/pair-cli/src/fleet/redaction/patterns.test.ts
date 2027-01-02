import { describe, expect, it } from 'vitest'
import { redact } from './redact'

// #879 AC1–2. All credentials are fictitious.
describe('redact', () => {
  // #981 AC1–2: construct fictitious installation tokens at runtime.
  const parts = ['demoHeader', 'demo-Payload_x', 'demo_Signature-y']
  const token = ['ghs', '123456', parts.join('.')].join('_')
  const partial = ['ghs', '123456', parts.slice(0, 2).join('.')].join('_')
  const older = ['ghs', 'Example123'].join('_')
  it.each([
    ['bare', token, '[REDACTED:github-token]'],
    ['sentence', `used ${token}.`, 'used [REDACTED:github-token].'],
    ['JSON', JSON.stringify({ token }), '{"token":"[REDACTED:github-token]"}'],
    ['partial', `token ${partial}`, 'token [REDACTED:github-token]'],
    ['older before dot', `see ${older}.log`, 'see [REDACTED:github-token].log'],
  ])('#981 redacts %s installation tokens', (_case, input, expected) => {
    expect(redact(input)).toBe(expected)
  })

  it.each([
    { platform: 'linux', eol: '\n' },
    { platform: 'win32', eol: '\r\n' },
  ])('#981 preserves $platform line endings around an installation token', ({ eol }) => {
    expect(redact(`GH_TOKEN: ${token}${eol}next line`)).toBe(
      `GH_TOKEN: [REDACTED:github-token]${eol}next line`,
    )
  })

  it.each(['ghp_', 'github_pat_', 'gho_', 'ghu_', 'ghs_', 'ghr_'])(
    'redacts a %s credential in free text',
    prefix => {
      expect(redact(`token ${prefix}Example123 rejected`)).toBe(
        'token [REDACTED:github-token] rejected',
      )
    },
  )

  it.each([
    ['aws-access-key', `AKIA${'A'.repeat(16)}`, '[REDACTED:aws-access-key]'],
    [
      'aws-secret-key',
      'AWS_SECRET_ACCESS_KEY=demo-secret',
      'AWS_SECRET_ACCESS_KEY=[REDACTED:aws-secret-key]',
    ],
    ['anthropic-key', 'sk-ant-demo-example', '[REDACTED:anthropic-key]'],
    ['openai-key', 'sk-proj-demo-example', '[REDACTED:openai-key]'],
    [
      'bearer-token',
      'Authorization: Bearer demo.bearer-value==',
      'Authorization: Bearer [REDACTED:bearer-token]',
    ],
    [
      'private-key',
      ['-----BEGIN RSA PRIVATE KEY-----', 'Example', '-----END RSA PRIVATE KEY-----'].join('\n'),
      '[REDACTED:private-key]',
    ],
    [
      'url-credentials',
      'https://demo:password@example.test/repo',
      'https://[REDACTED:url-credentials]@example.test/repo',
    ],
    [
      'env-secret',
      'export SERVICE_TOKEN="value with spaces"',
      'export SERVICE_TOKEN=[REDACTED:env-secret]',
    ],
    ['env-secret', 'SERVICE_SECRET=demo', 'SERVICE_SECRET=[REDACTED:env-secret]'],
    ['env-secret', 'SERVICE_KEY=demo', 'SERVICE_KEY=[REDACTED:env-secret]'],
    ['env-secret', 'PASSWORD=demo', 'PASSWORD=[REDACTED:env-secret]'],
  ])('redacts %s credentials', (_, input, expected) => {
    expect(redact(input)).toBe(expected)
  })

  it('preserves ordinary text and the conventional Git SSH login', () => {
    const text = 'fetch ssh://git@example.test/org/repo; all good'
    expect(redact(text)).toBe(text)
  })
})
