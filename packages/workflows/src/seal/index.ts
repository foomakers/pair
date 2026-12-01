import { createHash } from 'node:crypto'

/** Where `prepare` records the seal and the gate reads it (fixed: a gate command receives no step outputs). */
export const SEAL_FILE = '.pair/working/fix-tdd-seal.json'

/** File path to sha256 (hex) of its bytes, as recorded at prepare. */
export type Seal = Readonly<Record<string, string>>

export type SealVerdict =
  | { status: 'ok' }
  | { status: 'seal-missing' }
  | { status: 'seal-invalid'; reason: string }
  | { status: 'modified'; file: string }

const sha256 = (content: Uint8Array): string => createHash('sha256').update(content).digest('hex')

function parseSeal(text: string): Seal | string {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return 'not JSON'
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    return 'not a JSON object of file hashes'
  const entries = Object.entries(parsed)
  if (entries.some(([, value]) => typeof value !== 'string')) return 'a hash is not a string'
  return Object.fromEntries(entries) as Seal
}

/**
 * Compares each sealed file against its current bytes. `read` returns the current
 * content, or `undefined` when the file no longer exists (a deletion is a change).
 */
export function checkSeal(
  sealText: string | undefined,
  read: (file: string) => Uint8Array | undefined,
): SealVerdict {
  if (sealText === undefined) return { status: 'seal-missing' }
  const seal = parseSeal(sealText)
  if (typeof seal === 'string') return { status: 'seal-invalid', reason: seal }
  for (const [file, expected] of Object.entries(seal)) {
    const content = read(file)
    if (content === undefined || sha256(content) !== expected) return { status: 'modified', file }
  }
  return { status: 'ok' }
}
