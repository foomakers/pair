import { Buffer } from 'node:buffer'
import { BUILT_IN_PATTERNS, type RedactionSpan } from './patterns'
import type { ProjectPattern } from './project-patterns'

const MAX_TEXT_BYTES = 64 * 1024

type RankedSpan = RedactionSpan & { name: string; priority: number }

function projectSpans(text: string, patterns: readonly ProjectPattern[]): RankedSpan[] {
  return patterns.flatMap(({ name, regex }, index) =>
    Array.from(text.matchAll(regex), match => ({
      start: match.index,
      end: match.index + match[0].length,
      name,
      priority: BUILT_IN_PATTERNS.length + index,
    })),
  )
}

function replaceSpans(text: string, spans: RankedSpan[]): string {
  spans.sort((a, b) => a.start - b.start || a.end - b.end || a.priority - b.priority)
  const merged: RankedSpan[] = []
  for (const span of spans) {
    const previous = merged.at(-1)
    if (previous && span.start < previous.end) {
      if (span.start === span.end) continue
      previous.end = Math.max(previous.end, span.end)
      if (span.priority < previous.priority) {
        previous.name = span.name
        previous.priority = span.priority
      }
    } else {
      merged.push(span)
    }
  }

  let end = 0
  let result = ''
  for (const span of merged) {
    result += `${text.slice(end, span.start)}[REDACTED:${span.name}]`
    end = span.end
  }
  return result + text.slice(end)
}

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
  const builtInSpans = BUILT_IN_PATTERNS.flatMap(({ name, spans }, priority) =>
    spans(bounded).map(span => ({ ...span, name, priority })),
  )
  const redacted = replaceSpans(bounded, [...builtInSpans, ...projectSpans(bounded, projectPatterns)])
  return truncated ? `${redacted}[TRUNCATED]` : redacted
}
