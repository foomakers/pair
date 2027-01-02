import { redactGitCredentials } from '#kb-manager/git-clone'

export type RedactionSpan = { start: number; end: number }

type BuiltInPattern = {
  name: string
  spans: (text: string) => RedactionSpan[]
}

function pattern(name: string, regex: RegExp, preservePrefix = false): BuiltInPattern {
  return {
    name,
    spans: text =>
      Array.from(text.matchAll(regex), match => ({
        start: match.index + (preservePrefix ? (match[1]?.length ?? 0) : 0),
        end: match.index + match[0].length,
      })),
  }
}

function urlCredentialSpans(text: string): RedactionSpan[] {
  const spans: RedactionSpan[] = []
  redactGitCredentials(text, (userinfo, start) => {
    spans.push({ start, end: start + userinfo.length })
    return userinfo
  })
  return spans
}

// An open quote consumes the rest of the text, including after a truncation.
const ENV_VALUE =
  /(?:(?<quote>["'`])(?:\\[\s\S]|(?!\k<quote>)[^\\])*(?:\k<quote>|\\?$)|\\(?:[\s\S]|$)|[^\s"'`\\;])+/

function assignment(name: string, variables: string): BuiltInPattern {
  return pattern(
    name,
    new RegExp(String.raw`\b(${variables}[^\S\r\n]*=[^\S\r\n]*)${ENV_VALUE.source}`, 'gi'),
    true,
  )
}

export const BUILT_IN_PATTERNS: readonly BuiltInPattern[] = [
  pattern('private-key', /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g),
  { name: 'url-credentials', spans: urlCredentialSpans },
  assignment('aws-secret-key', 'AWS_SECRET_ACCESS_KEY'),
  assignment(
    'env-secret',
    '(?!AWS_SECRET_ACCESS_KEY\\b)(?:\\w*_(?:TOKEN|SECRET|KEY|PASSWORD)|PASSWORD)',
  ),
  pattern('bearer-token', /(\bAuthorization:[^\S\r\n]*Bearer[^\S\r\n]+)[^\s"',;]+/gi, true),
  pattern(
    'github-token',
    /ghs_[a-z0-9]+_[\w-]+(?:\.[\w-]+)*|(?:gh[pousr]_|github_pat_)[a-z0-9_]+/gi,
  ),
  pattern('aws-access-key', /(?:AKIA|ASIA)[A-Z0-9]{16}/g),
  pattern('anthropic-key', /sk-ant-[a-z0-9_-]+/gi),
  pattern('openai-key', /sk-[a-z0-9_-]+/gi),
]
