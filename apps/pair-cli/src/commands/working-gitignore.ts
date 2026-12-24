import type { FileSystemService } from '@pair/content-ops'

/** US-576 AC7: run state under `.pair/working/` is local — never committed. */
export const WORKING_IGNORE_LINE = '.pair/working/'

/** Adds `line` (a directory) to `<root>/.gitignore` when no line ignores it yet; returns whether it wrote. */
export async function ensureIgnored(
  fs: FileSystemService,
  root: string,
  line: string,
): Promise<boolean> {
  const bare = line.replace(/\/$/, '')
  const equivalent = new Set([bare, `${bare}/`, `/${bare}`, `/${bare}/`])
  const path = fs.resolve(root, '.gitignore')
  const current = fs.existsSync(path) ? fs.readFileSync(path) : ''
  if (current.split(/\r?\n/).some(existing => equivalent.has(existing.trim()))) return false
  const separator = current.length > 0 && !current.endsWith('\n') ? '\n' : ''
  await fs.writeFile(path, `${current}${separator}${line}\n`)
  return true
}

export const ensureWorkingIgnored = (fs: FileSystemService, root: string): Promise<boolean> =>
  ensureIgnored(fs, root, WORKING_IGNORE_LINE)
