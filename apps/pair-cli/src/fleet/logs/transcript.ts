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
  for (let start = truncated ? bytes.indexOf(0x0a) + 1 : 0; start < bytes.length; ) {
    const end = bytes.indexOf(0x0a, start)
    if (end < 0) break
    const line = transcriptLine(bytes.subarray(start, end), sessionId)
    const lineBytes = Buffer.byteLength(line)
    start = end + 1
    if (size + lineBytes > LINE_BYTES) {
      chunks.push(chunk)
      chunk = ''
      size = 0
    }
    chunk += lineBytes > LINE_BYTES ? TRUNCATED : line
    size += lineBytes > LINE_BYTES ? TRUNCATED.length : lineBytes
  }
  if (chunk) chunks.push(chunk)
  return chunks
}

export async function readTranscript(fs: FileSystemService, sessionId: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)) return undefined
  try {
    const path = await transcriptPath(fs, sessionId)
    if (!path) return undefined
    const file = await openReadFile(path, { noFollow: true })
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.nlink !== 1 || (await fs.realpath(path)) !== path) return undefined
      const start = Math.max(0, stat.size - MAX_LOG_BYTES)
      const buffer = Buffer.alloc(stat.size - start)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
      return chunkLines(buffer.subarray(0, bytesRead), sessionId, start > 0)
    } finally {
      await file.close()
    }
  } catch {
    return undefined
  }
}
