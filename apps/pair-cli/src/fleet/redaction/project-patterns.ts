import { fileSystemService, type FileSystemService } from '@pair/content-ops'
import { join } from 'node:path'
import { BUILT_IN_PATTERNS } from './patterns'

export interface ProjectPattern {
  readonly name: string
  readonly regex: RegExp
}

const BUILT_IN_NAMES = new Set(BUILT_IN_PATTERNS.map(pattern => pattern.name))

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readConfig(file: string, fs: Pick<FileSystemService, 'readFileSync'>): string | undefined {
  try {
    return fs.readFileSync(file)
  } catch (error) {
    if (isRecord(error) && error['code'] === 'ENOENT') return undefined
    throw new Error(`${file}: cannot read redaction configuration`)
  }
}

function findBuiltInName(key: string, value: unknown): string | undefined {
  const pending = [key, value]
  while (pending.length > 0) {
    const item = pending.pop()
    if (typeof item === 'string' && BUILT_IN_NAMES.has(item)) return item
    if (Array.isArray(item)) {
      for (const element of item) pending.push(element)
    } else if (isRecord(item)) {
      for (const [field, content] of Object.entries(item)) {
        if (field !== 'regex') pending.push(field, content)
      }
    }
  }
  return undefined
}

function parseConfig(source: string, file: string): unknown[] {
  let config: unknown
  try {
    config = JSON.parse(source)
  } catch {
    throw new Error(`${file}: invalid JSON`)
  }

  if (!isRecord(config)) throw new Error(`${file}: expected a patterns array`)
  for (const [key, value] of Object.entries(config)) {
    if (key === 'patterns') continue
    const reserved = findBuiltInName(key, value)
    if (reserved) throw new Error(`${file}: cannot configure built-in pattern ${reserved}`)
    throw new Error(`${file}: only the patterns field is supported`)
  }
  const { patterns } = config
  if (!Array.isArray(patterns)) throw new Error(`${file}: expected a patterns array`)
  return patterns
}

function compilePattern(entry: unknown, file: string, names: Set<string>): ProjectPattern {
  if (!isRecord(entry) || typeof entry['name'] !== 'string') {
    throw new Error(`${file}: project pattern must have a string name`)
  }

  const { name, regex } = entry
  const label = `${file}: pattern ${JSON.stringify(name)}`
  if (name.length === 0 || /[^a-z0-9-]/.test(name)) throw new Error(`${label} has an invalid name`)
  if (names.has(name)) throw new Error(`${label} uses a reserved or duplicate name`)
  if (typeof regex !== 'string' || Object.keys(entry).length !== 2) {
    throw new Error(`${label} must contain only name and regex strings`)
  }

  try {
    return { name, regex: new RegExp(regex, 'g') }
  } catch {
    throw new Error(`${label} has an invalid regex`)
  }
}

export function loadProjectPatterns(
  repoRoot: string,
  fs: Pick<FileSystemService, 'readFileSync'> = fileSystemService,
  pathService: { join: typeof join } = { join },
): readonly ProjectPattern[] {
  const file = pathService.join(repoRoot, '.pair', 'fleet', 'redaction.json')
  const source = readConfig(file, fs)
  if (source === undefined) return []

  const names = new Set(BUILT_IN_NAMES)
  return parseConfig(source, file).map(entry => {
    const pattern = compilePattern(entry, file, names)
    names.add(pattern.name)
    return pattern
  })
}
