import { constants } from 'node:buffer'
import { createHash } from 'node:crypto'
import type { openReadFile } from '@pair/content-ops'
import { MAX_LOG_BYTES } from '../protocol'
import { isRecord } from '../protocol/validate'
import type { RedactionSpan } from '../redaction/patterns'
import type { ProjectPattern } from '../redaction/project-patterns'
import { createTranscriptRedactor } from '../redaction/redact'
import type { TranscriptPosition } from './transcript'

export const LINE_BYTES = 65_536
const READ_BYTES = 256 * 1024
const BATCH_BYTES = 1_000_000
const MAX_CONTEXT_BYTES = 50_000_000
const truncation = Buffer.from('[TRUNCATED]\n')

type File = Awaited<ReturnType<typeof openReadFile>>

function blockText(value: unknown): string {
  if (!isRecord(value)) return ''
  if (value['type'] === 'tool_use' && typeof value['name'] === 'string') {
    return `[tool: ${value['name']}]\n`
  }
  if (value['type'] === 'text' && typeof value['text'] === 'string') return value['text']
  if (value['type'] === 'tool_result') {
    if (typeof value['content'] === 'string') return value['content']
    if (Array.isArray(value['content'])) return value['content'].map(blockText).join('\n')
  }
  return ''
}

function messageLine(record: Record<string, unknown>): string {
  const role = record['type']
  if ((role !== 'user' && role !== 'assistant') || !isRecord(record['message'])) return ''
  const content = record['message']['content']
  const text = Array.isArray(content) ? content.map(blockText).filter(Boolean).join('\n') : content
  return typeof text === 'string' && text.length ? `${role}: ${text}\n` : ''
}

function transcriptLine(line: Buffer, sessionId: string): string | undefined {
  try {
    const record: unknown = JSON.parse(line.toString('utf8'))
    return isRecord(record) && record['sessionId'] === sessionId ? messageLine(record) : ''
  } catch {
    // An undecodable oversized record could contain the start of a multiline match.
    return line.length - 1 > LINE_BYTES ? undefined : ''
  }
}

// Keep physical records intact for JSON decoding, including the newline for the digest.
async function* completeRecords(file: File, size: number) {
  const parts: Buffer[] = []
  let recordBytes = 0
  for (let offset = 0; offset < size; ) {
    const buffer = Buffer.allocUnsafe(Math.min(READ_BYTES, size - offset))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
    if (!bytesRead) return
    offset += bytesRead
    const bytes = buffer.subarray(0, bytesRead)
    for (let start = 0; start < bytesRead; ) {
      const newline = bytes.indexOf(0x0a, start)
      const end = newline === -1 ? bytesRead : newline + 1
      const part = bytes.subarray(start, end)
      recordBytes += part.length
      if (recordBytes > MAX_CONTEXT_BYTES) {
        yield undefined
        return
      }
      parts.push(part)
      if (newline !== -1) {
        yield parts.length === 1 ? part : Buffer.concat(parts, recordBytes)
        parts.length = 0
        recordBytes = 0
      }
      start = end
    }
  }
}

export const continuationByte = (byte: number) => (byte & 0xc0) === 0x80

function appendTail(tail: Buffer, text: string): Buffer {
  // Encode only the redacted suffix, with one extra code unit to detect overflow.
  const suffix = text.slice(-MAX_LOG_BYTES - 1)
  const bytes = Buffer.concat([tail, Buffer.from(suffix.replaceAll('\0', '\uFFFD'))])
  if (bytes.length <= MAX_LOG_BYTES) return bytes
  let start = bytes.length - MAX_LOG_BYTES + truncation.length
  while (continuationByte(bytes[start]!)) start++
  return Buffer.concat([truncation, bytes.subarray(start)])
}

function redactedBatches(patterns: readonly ProjectPattern[]) {
  const redact = createTranscriptRedactor(patterns)
  const parts: string[] = []
  const omitted: RedactionSpan[] = []
  let tail: Buffer = Buffer.alloc(0)
  let length = 0
  let bytes = 0
  let nextBatch = BATCH_BYTES

  function flush(final: boolean) {
    const redacted = redact(parts.join(''), omitted, final)
    if (redacted === undefined) {
      nextBatch = Math.min(bytes * 2, MAX_CONTEXT_BYTES)
      return
    }
    tail = appendTail(tail, redacted)
    parts.length = 0
    omitted.length = 0
    length = 0
    bytes = 0
    nextBatch = BATCH_BYTES
  }

  return {
    append(text: string, recordBytes: number) {
      if (!text) return true
      const textBytes = Buffer.byteLength(text)
      // Project regexes need a single input string, even across built-in batch boundaries.
      if (patterns.length) {
        if (length + text.length > constants.MAX_STRING_LENGTH) return false
      } else if (bytes + textBytes > MAX_CONTEXT_BYTES) {
        flush(false)
        if (bytes + textBytes > MAX_CONTEXT_BYTES) return false
      }
      // Match against the original record before hiding it. It may open a span in the tail.
      if (recordBytes > LINE_BYTES || textBytes > LINE_BYTES) {
        omitted.push({ start: length, end: length + text.length - 1 })
      }
      parts.push(text)
      length += text.length
      bytes += textBytes
      if (!patterns.length && bytes >= nextBatch) flush(false)
      return true
    },
    finish() {
      flush(true)
      return tail
    },
  }
}

export async function readCapture(
  file: File,
  size: number,
  {
    sessionId,
    patterns,
    prior,
  }: {
    sessionId: string
    patterns: readonly ProjectPattern[]
    prior: TranscriptPosition | undefined
  },
) {
  const batches = redactedBatches(patterns)
  const hash = createHash('sha256')
  let consumed = 0
  let prefixMatches = prior?.consumed === 0
  const result = (text: Buffer) => ({ text, consumed, digest: hash.digest('hex'), prefixMatches })

  for await (const record of completeRecords(file, size)) {
    if (!record) return result(truncation)
    const decoded = transcriptLine(record, sessionId)
    if (decoded === undefined || !batches.append(decoded, record.length - 1))
      return result(truncation)
    consumed += record.length
    hash.update(record)
    if (consumed === prior?.consumed) prefixMatches = hash.copy().digest('hex') === prior.digest
  }
  if (patterns.length && consumed !== size) return result(truncation)
  return result(batches.finish())
}
