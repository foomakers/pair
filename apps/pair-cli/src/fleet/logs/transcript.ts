import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openReadFile, type FileSystemService } from '@pair/content-ops'
import { MAX_LOG_BYTES } from '../protocol'
import { isRecord } from '../protocol/validate'

const LINE_BYTES = 65_536
const TRUNCATED = '[TRUNCATED]\n'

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
  if (line.length > LINE_BYTES) return TRUNCATED
  try {
    const record: unknown = JSON.parse(line.toString('utf8'))
    return isRecord(record) && record['sessionId'] === sessionId ? messageLine(record) : ''
  } catch {
    return ''
  }
}

function chunkLines(bytes: Buffer, sessionId: string, truncated: boolean): string[] {
  const chunks: string[] = []
  let chunk = truncated ? TRUNCATED : ''
  let size = Buffer.byteLength(chunk)
  const firstLine = truncated ? bytes.indexOf(0x0a) + 1 : 0
  if (truncated && firstLine === 0) return [TRUNCATED]
  for (let start = firstLine; start < bytes.length; ) {
    const end = bytes.indexOf(0x0a, start)
    if (end < 0) break
    const decoded = transcriptLine(bytes.subarray(start, end), sessionId)
    const line = Buffer.byteLength(decoded) > LINE_BYTES ? TRUNCATED : decoded
    const lineBytes = Buffer.byteLength(line)
    start = end + 1
    if (size + lineBytes > LINE_BYTES) {
      chunks.push(chunk)
      chunk = ''
      size = 0
    }
    chunk += line
    size += lineBytes
  }
  if (chunk) chunks.push(chunk)
  return chunks
}

type File = Awaited<ReturnType<typeof openReadFile>>
type FileStat = Awaited<ReturnType<FileSystemService['stat']>>

export interface TranscriptPosition {
  readonly path: string
  readonly sessionId: string
  readonly dev: number
  readonly ino: number
  readonly size: number
  readonly modifiedAt: number
  readonly changedAt: number
  readonly start: number
  readonly consumed: number
  readonly digest: string
}

const fingerprint = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function readBytes(file: File, start: number, end: number): Promise<Buffer> {
  const buffer = Buffer.alloc(end - start)
  let position = 0
  while (position < buffer.length) {
    const { bytesRead } = await file.read(
      buffer,
      position,
      buffer.length - position,
      start + position,
    )
    if (!bytesRead) break
    position += bytesRead
  }
  return buffer.subarray(0, position)
}

function sameFile(previous: TranscriptPosition, stat: FileStat) {
  return previous.dev === stat.dev && previous.ino === stat.ino
}

function unchanged(previous: TranscriptPosition, stat: FileStat) {
  return (
    previous.size === stat.size &&
    previous.modifiedAt === stat.mtimeMs &&
    previous.changedAt === stat.ctimeMs
  )
}

async function unchangedPrefix(
  file: File,
  previous: TranscriptPosition,
  start: number,
  end: number,
) {
  if (previous.consumed < start || previous.consumed > end) return undefined
  const prefix = await readBytes(file, previous.start, previous.consumed)
  return fingerprint(prefix) === previous.digest ? prefix : undefined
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
  }: {
    path: string
    sessionId: string
    previous: TranscriptPosition | undefined
  },
) {
  const prior = previousFile(path, sessionId, stat, previous)
  if (prior && unchanged(prior, stat)) return { position: prior, chunks: [], reset: false }

  const start = Math.max(0, stat.size - MAX_LOG_BYTES)
  // Compare the retained prefix to detect a rewrite even when the file grew.
  const prefix = prior && (await unchangedPrefix(file, prior, start, stat.size))
  const reset = prefix === undefined
  const offset = reset ? start : prior!.consumed
  const bytes = await readBytes(file, offset, stat.size)
  const complete = bytes.subarray(0, bytes.lastIndexOf(0x0a) + 1)
  const tail = reset ? complete : Buffer.concat([prefix!, complete]).subarray(start - prior!.start)
  const position = {
    path,
    sessionId,
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    modifiedAt: stat.mtimeMs,
    changedAt: stat.ctimeMs,
    start,
    consumed: offset + complete.length,
    digest: fingerprint(tail),
  }
  return { position, chunks: chunkLines(complete, sessionId, reset && start > 0), reset }
}

export async function readTranscript(
  fs: FileSystemService,
  sessionId: string,
  previous?: TranscriptPosition,
) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)) return undefined
  try {
    const path = await transcriptPath(fs, sessionId)
    if (!path) return undefined
    const file = await openReadFile(path, { noFollow: true })
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.nlink !== 1 || (await fs.realpath(path)) !== path) return undefined
      return await transcriptUpdate(file, stat, { path, sessionId, previous })
    } finally {
      await file.close()
    }
  } catch {
    return undefined
  }
}
