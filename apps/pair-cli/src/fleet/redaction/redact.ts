import { Buffer } from 'node:buffer'
import { BUILT_IN_PATTERNS } from './patterns'
import type { ProjectPattern } from './project-patterns'

const MAX_TEXT_BYTES = 64 * 1024

export function redact(
  text: string | Uint8Array,
  projectPatterns: readonly ProjectPattern[] = [],
): string {
  const bytes = typeof text === 'string' ? Buffer.from(text.slice(0, MAX_TEXT_BYTES + 1)) : text
  const truncated = bytes.length > MAX_TEXT_BYTES
  // Project expressions may span lines, so no complete line is safe to retain at a cut.
  if (truncated && projectPatterns.length > 0) return '[TRUNCATED]'

  // Drop the incomplete line before decoding or matching so a split credential cannot escape.
  const end = truncated ? bytes.subarray(0, MAX_TEXT_BYTES).lastIndexOf(0x0a) + 1 : bytes.length
  const bounded = Buffer.from(bytes.buffer, bytes.byteOffset, end).toString('utf8')
  const baseRedacted = BUILT_IN_PATTERNS.reduce((value, rule) => rule.apply(value), bounded)
  const redacted = projectPatterns.reduce(
    (value, { name, regex }) => value.replaceAll(regex, `[REDACTED:${name}]`),
    baseRedacted,
  )
  return truncated ? `${redacted}[TRUNCATED]` : redacted
}
