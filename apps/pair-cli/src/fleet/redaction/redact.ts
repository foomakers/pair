import { Buffer } from 'node:buffer'
import { Script } from 'node:vm'
import { BUILT_IN_PATTERNS, type RedactionSpan } from './patterns'
import type { ProjectPattern } from './project-patterns'

const MAX_TEXT_BYTES = 64 * 1024
const PROJECT_MATCH_BUDGET_MS = 50
// Only this fixed script is executed. Configured expressions are RegExp data.
const RUN_PROJECT_MATCHES = new Script('match()')

type RankedSpan = RedactionSpan & { name: string; priority: number }

function projectSpans(text: string, patterns: readonly ProjectPattern[]): RankedSpan[] {
  return patterns.flatMap(({ name, regex }, index) => {
    regex.lastIndex = 0
    return Array.from(text.matchAll(regex), match => ({
      start: match.index,
      end: match.index + match[0].length,
      name,
      priority: BUILT_IN_PATTERNS.length + index,
    }))
  })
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
    const marker = span.priority === -1 ? '[TRUNCATED]' : `[REDACTED:${span.name}]`
    result += text.slice(end, span.start) + marker
    end = span.end
  }
  return result + text.slice(end)
}

function builtInSpans(text: string): RankedSpan[] {
  return BUILT_IN_PATTERNS.flatMap(({ name, spans }, priority) =>
    spans(text).map(span => ({ ...span, name, priority })),
  )
}

function redactText(
  text: string | Uint8Array,
  hasProjectPatterns: boolean,
  matchProject: (text: string) => RankedSpan[],
  maxTextBytes: number,
): string {
  const bytes = typeof text === 'string' ? Buffer.from(text.slice(0, maxTextBytes + 1)) : text
  const truncated = bytes.length > maxTextBytes
  // Project expressions may span lines, so no complete line is safe to retain at a cut.
  if (truncated && hasProjectPatterns) return '[TRUNCATED]'

  // Drop the incomplete line before decoding or matching so a split credential cannot escape.
  const end = truncated ? bytes.subarray(0, maxTextBytes).lastIndexOf(0x0a) + 1 : bytes.length
  const bounded = Buffer.from(bytes.buffer, bytes.byteOffset, end).toString('utf8')
  const redacted = replaceSpans(bounded, [...builtInSpans(bounded), ...matchProject(bounded)])
  return truncated ? `${redacted}[TRUNCATED]` : redacted
}

function boundedProjectMatcher(patterns: readonly ProjectPattern[]) {
  let remaining = PROJECT_MATCH_BUDGET_MS
  return (text: string): RankedSpan[] => {
    if (!patterns.length) return []
    const timeout = Math.floor(remaining)
    if (timeout < 1) throw new Error('Project redaction budget exhausted')

    const started = performance.now()
    let spans: RankedSpan[]
    try {
      spans = RUN_PROJECT_MATCHES.runInNewContext(
        { match: () => projectSpans(text, patterns) },
        { timeout },
      ) as RankedSpan[]
    } finally {
      remaining -= performance.now() - started
    }
    if (remaining < 0) throw new Error('Project redaction budget exhausted')
    return spans
  }
}

export function createRedactor(
  patterns: readonly ProjectPattern[] = [],
  maxTextBytes = MAX_TEXT_BYTES,
) {
  const matchProject = boundedProjectMatcher(patterns)
  return (text: string | Uint8Array) =>
    redactText(text, patterns.length > 0, matchProject, maxTextBytes)
}

export function createTranscriptRedactor(patterns: readonly ProjectPattern[]) {
  const matchProject = boundedProjectMatcher(patterns)
  return (text: string, omitted: readonly RedactionSpan[], final: boolean) => {
    const spans = builtInSpans(text)
    // Batches end at a record newline. A built-in match reaching it can continue.
    if (!final && spans.some(span => span.end === text.length)) return undefined
    const masks = omitted.map(span => ({ ...span, name: '', priority: -1 }))
    return replaceSpans(text, [...spans, ...matchProject(text), ...masks])
  }
}

export function redact(text: string | Uint8Array, projectPatterns?: readonly ProjectPattern[]) {
  return createRedactor(projectPatterns)(text)
}
