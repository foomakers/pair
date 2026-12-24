import { Buffer } from 'node:buffer'
import { BUILT_IN_PATTERNS } from './patterns'

const MAX_TEXT_BYTES = 64 * 1024

export function redact(text: string | Uint8Array): string {
  const bytes = typeof text === 'string' ? Buffer.from(text.slice(0, MAX_TEXT_BYTES + 1)) : text
  const truncated = bytes.length > MAX_TEXT_BYTES
  // Drop the incomplete line before decoding or matching so a split credential cannot escape.
  const end = truncated ? bytes.subarray(0, MAX_TEXT_BYTES).lastIndexOf(0x0a) + 1 : bytes.length
  const bounded = Buffer.from(bytes.buffer, bytes.byteOffset, end).toString('utf8')
  const redacted = BUILT_IN_PATTERNS.reduce((value, rule) => rule.apply(value), bounded)
  return truncated ? `${redacted}[TRUNCATED]` : redacted
}
