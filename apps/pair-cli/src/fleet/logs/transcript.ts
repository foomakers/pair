import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openReadFile, type FileSystemService } from '@pair/content-ops'
import type { ProjectPattern } from '../redaction/project-patterns'
import { continuationByte, LINE_BYTES, readCapture } from './transcript-capture'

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

  const capture = await readCapture(file, stat.size, { sessionId, patterns, prior })
  if (!unchanged(stat, await file.stat())) return undefined
  const { text, consumed, digest, prefixMatches } = capture
  // Rewrite or compaction starts a new capture, as does a change to redacted text already sent.
  const append =
    prior !== undefined && prefixMatches && matchesPrefix(text, prior.textBytes, prior.textDigest)
  const position = {
    path,
    sessionId,
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    consumed,
    digest,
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
