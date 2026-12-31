import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openReadFile, type FileSystemService } from '@pair/content-ops'
import { MAX_LOG_BYTES } from '../protocol'
import { isRecord } from '../protocol/validate'
import type { ProjectPattern } from '../redaction/project-patterns'
import { createRedactor } from '../redaction/redact'

const LINE_BYTES = 65_536
const MAX_CONTEXT_BYTES = 50_000_000
const TRUNCATED = '[TRUNCATED]\n'
const truncation = Buffer.from(TRUNCATED)

async function transcriptPath(fs: FileSystemService, sessionId: string) {
  const root = await fs.realpath(
    join(process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude'), 'projects'),
  )
  const projects = await fs.readdir(root)
  let match: string | undefined
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const file = join(root, project.name, `${sessionId}.jsonl`)
    if ((await fs.realpath(file).catch(() => undefined)) !== file) continue
    if (match !== undefined) return undefined
    match = file
  }
  return match
}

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

function transcriptLine(line: Buffer, sessionId: string): string {
  try {
    const record: unknown = JSON.parse(line.toString('utf8'))
    return isRecord(record) && record['sessionId'] === sessionId ? messageLine(record) : ''
  } catch {
    return ''
  }
}

function completeLines(bytes: Buffer, sessionId: string) {
  const lines: string[] = []
  for (let start = 0; start < bytes.length; ) {
    const end = bytes.indexOf(0x0a, start)
    // An omitted record can open a multiline span that continues into later records.
    if (end - start > LINE_BYTES) return { lines, missingContext: true }
    const decoded = transcriptLine(bytes.subarray(start, end), sessionId)
    if (Buffer.byteLength(decoded) > LINE_BYTES) return { lines, missingContext: true }
    lines.push(decoded)
    start = end + 1
  }
  return { lines, missingContext: false }
}

const continuationByte = (byte: number) => (byte & 0xc0) === 0x80

function chunkText(bytes: Buffer, start: number): string[] {
  const chunks: string[] = []
  while (start < bytes.length) {
    let end = Math.min(bytes.length, start + LINE_BYTES)
    while (end < bytes.length && continuationByte(bytes[end]!)) end--
    chunks.push(bytes.toString('utf8', start, end))
    start = end
  }
  return chunks
}

function redactedTail(text: string): Buffer {
  const bytes = Buffer.from(text.replaceAll('\0', '\uFFFD'))
  if (bytes.length <= MAX_LOG_BYTES) return bytes
  let start = bytes.length - MAX_LOG_BYTES + truncation.length
  while (continuationByte(bytes[start]!)) start++
  return Buffer.concat([truncation, bytes.subarray(start)])
}

function captureText(
  bytes: Buffer,
  {
    sessionId,
    complete,
    patterns,
  }: { sessionId: string; complete: boolean; patterns: readonly ProjectPattern[] },
) {
  const { lines, missingContext } = completeLines(bytes, sessionId)
  if (patterns.length && (missingContext || !complete)) return truncation
  const redact = createRedactor(patterns, MAX_CONTEXT_BYTES)
  return redactedTail(redact(lines.join('')) + (missingContext ? TRUNCATED : ''))
}

type File = Awaited<ReturnType<typeof openReadFile>>
type FileStat = Awaited<ReturnType<FileSystemService['stat']>>

export interface TranscriptPosition {
  readonly path: string
  readonly sessionId: string
  readonly dev: number
  readonly ino: number
  readonly size: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly consumed: number
  readonly digest: string
  readonly textBytes: number
  readonly textDigest: string
}

const fingerprint = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function readBytes(file: File, size: number): Promise<Buffer> {
  const buffer = Buffer.alloc(size)
  let position = 0
  while (position < buffer.length) {
    const { bytesRead } = await file.read(buffer, position, buffer.length - position, position)
    if (!bytesRead) break
    position += bytesRead
  }
  return buffer.subarray(0, position)
}

function sameFile(previous: TranscriptPosition, stat: FileStat) {
  return previous.dev === stat.dev && previous.ino === stat.ino
}

function unchanged(previous: Pick<FileStat, 'size' | 'mtimeMs' | 'ctimeMs'>, stat: FileStat) {
  return (
    previous.size === stat.size &&
    previous.mtimeMs === stat.mtimeMs &&
    previous.ctimeMs === stat.ctimeMs
  )
}

function matchesPrefix(bytes: Buffer, length: number, digest: string) {
  return length <= bytes.length && fingerprint(bytes.subarray(0, length)) === digest
}

function previousFile(
  path: string,
  sessionId: string,
  stat: FileStat,
  previous?: TranscriptPosition,
) {
  if (previous?.path === path && previous.sessionId === sessionId && sameFile(previous, stat))
    return previous
  return undefined
}

async function transcriptUpdate(
  file: File,
  stat: FileStat,
  {
    path,
    sessionId,
    previous,
    patterns,
  }: {
    path: string
    sessionId: string
    previous: TranscriptPosition | undefined
    patterns: readonly ProjectPattern[]
  },
) {
  const prior = previousFile(path, sessionId, stat, previous)
  if (prior && unchanged(prior, stat)) return { position: prior, chunks: [], reset: false }

  // Read from the beginning so a tail never loses the opening of a multiline match.
  const tooLarge = stat.size > MAX_CONTEXT_BYTES
  const bytes = tooLarge ? Buffer.alloc(0) : await readBytes(file, stat.size)
  if (!unchanged(stat, await file.stat())) return undefined
  const complete = bytes.subarray(0, bytes.lastIndexOf(0x0a) + 1)
  const text = tooLarge
    ? truncation
    : captureText(complete, { sessionId, complete: complete.length === stat.size, patterns })
  // Rewrite or compaction starts a new capture, as does a change to redacted text already sent.
  const append =
    prior !== undefined &&
    matchesPrefix(complete, prior.consumed, prior.digest) &&
    matchesPrefix(text, prior.textBytes, prior.textDigest)
  const position = {
    path,
    sessionId,
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    consumed: complete.length,
    digest: fingerprint(complete),
    textBytes: text.length,
    textDigest: fingerprint(text),
  }
  return { position, chunks: chunkText(text, append ? prior.textBytes : 0), reset: !append }
}

export async function readTranscript(
  fs: FileSystemService,
  sessionId: string,
  previous?: TranscriptPosition,
  patterns: readonly ProjectPattern[] = [],
) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)) return undefined
  try {
    const path = await transcriptPath(fs, sessionId)
    if (!path) return undefined
    const file = await openReadFile(path, { noFollow: true })
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.nlink !== 1 || (await fs.realpath(path)) !== path) return undefined
      return await transcriptUpdate(file, stat, { path, sessionId, previous, patterns })
    } finally {
      await file.close()
    }
  } catch {
    return undefined
  }
}
