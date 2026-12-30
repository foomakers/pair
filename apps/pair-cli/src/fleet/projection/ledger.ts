import { createHash } from 'node:crypto'
import type { FileSystemService } from '@pair/content-ops'
import { readLedger } from '@pair/workflows'

export function ledgerIdentity(name: string) {
  const match = /^([\w][\w.-]*)--([\w][\w-]*)\.jsonl$/.exec(name)
  if (!match || match[2]!.includes('--')) return undefined
  return { runId: match[1]!, instanceId: match[2]! }
}

export interface LedgerPosition {
  readonly digest: string
  readonly lines: readonly string[]
}

const fingerprint = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function changedRows(bytes: Buffer, end: number, runId: string, cursor: LedgerPosition | number) {
  const lines = typeof cursor === 'number' ? [] : cursor.lines.slice()
  const offset = typeof cursor === 'number' ? cursor : 0
  const rows = []
  for (let start = 0, index = 0; start < end; index++) {
    const next = bytes.indexOf(0x0a, start) + 1
    const line = bytes.subarray(start, next)
    start = next
    const hash = fingerprint(line)
    if (lines[index] === hash) continue
    lines[index] = hash
    // Upgrade the old byte cursor without replaying its completed prefix.
    if (next <= offset) continue
    try {
      const parsed = readLedger(line, true)
      if (parsed.run === runId) rows.push(...parsed.rows)
    } catch {
      // A malformed completed line cannot mask the valid rows after it.
    }
  }
  return { lines, rows }
}

/** The workflow writer settles rows in place. Track each completed line independently of its byte offset. */
export async function readLedgerTail(
  fs: FileSystemService,
  file: string,
  runId: string,
  cursor: LedgerPosition | number,
): Promise<{ position: LedgerPosition; rows: ReturnType<typeof readLedger>['rows'] } | undefined> {
  let bytes: Buffer
  try {
    bytes = await fs.readFileBytes(file)
  } catch {
    return undefined
  }
  const end = bytes.lastIndexOf(0x0a) + 1
  if (!end) return undefined
  const digest = fingerprint(bytes.subarray(0, end))
  const previous = typeof cursor === 'number' ? undefined : cursor
  if (previous?.digest === digest) return undefined

  const { lines, rows } = changedRows(bytes, end, runId, cursor)
  return { position: { digest, lines }, rows }
}
