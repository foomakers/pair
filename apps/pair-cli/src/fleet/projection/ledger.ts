import type { FileSystemService } from '@pair/content-ops'
import { readLedger } from '@pair/workflows'

export function ledgerIdentity(name: string) {
  const match = /^([\w][\w.-]*)--([\w][\w-]*)\.jsonl$/.exec(name)
  if (!match || match[2]!.includes('--')) return undefined
  return { runId: match[1]!, instanceId: match[2]! }
}

/** Append-only byte position, including across the engine's atomic file replacements. */
export async function readLedgerTail(
  fs: FileSystemService,
  file: string,
  runId: string,
  offset: number,
): Promise<{ offset: number; rows: ReturnType<typeof readLedger>['rows'] } | undefined> {
  let bytes: Buffer
  try {
    if ((await fs.stat(file)).size <= offset) return undefined
    bytes = await fs.readFileBytes(file)
  } catch {
    return undefined
  }
  const end = bytes.lastIndexOf(0x0a) + 1
  if (end <= offset) return undefined
  const rows = []
  for (let start = offset; start < end; ) {
    const next = bytes.indexOf(0x0a, start) + 1
    try {
      const parsed = readLedger(bytes.subarray(start, next), true)
      if (parsed.run === runId) rows.push(...parsed.rows)
    } catch {
      // A malformed completed line cannot mask the valid rows after it.
    }
    start = next
  }
  return { offset: end, rows }
}
