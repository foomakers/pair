import { describe, it, expect } from 'vitest'
import { fileSystemService } from '@pair/content-ops'
import { join } from 'path'

const REPO_ROOT = join(__dirname, '..', '..', '..', '..')
const datasetRoot = join(REPO_ROOT, 'packages/knowledge-hub/dataset')
const agentsDir = join(datasetRoot, '.agents')
const installedDir = join(REPO_ROOT, '.claude/agents')

function listFiles(dir: string, prefix = ''): string[] {
  return fileSystemService
    .readdirSync(dir)
    .flatMap(entry => {
      const relative = prefix + entry.name
      if (!entry.isDirectory()) return [relative]
      return entry.name.startsWith('.') ? [] : listFiles(join(dir, entry.name), relative + '/')
    })
    .sort()
}

describe('shipped agent definitions', () => {
  it('matches the installed mirror byte for byte', () => {
    const shipped = listFiles(agentsDir)
    expect(shipped.length).toBeGreaterThan(0)
    expect(listFiles(installedDir)).toEqual(shipped)
    for (const file of shipped) {
      expect(fileSystemService.readFileSync(join(installedDir, file)), file).toBe(
        fileSystemService.readFileSync(join(agentsDir, file)),
      )
    }
  })

  it('every dataset-relative path a shipped artifact names exists in the dataset', () => {
    const missing: string[] = []
    for (const file of listFiles(agentsDir)) {
      const src = fileSystemService.readFileSync(join(agentsDir, file))
      // Backticked paths rooted at a dataset directory — the shape these files use to point
      // a reader at a document.
      for (const m of src.matchAll(/`((?:\.pair|\.claude|\.github)\/[^`\s]+\.[a-z]{2,4})`/g)) {
        const rel = m[1]!
        // `<story-id>` and friends are PATTERNS the agent fills in at runtime, not references
        // to a file that should exist. Only concrete paths are resolvable.
        if (rel.includes('<')) continue
        // `.claude/**` is INSTALLED output, not dataset content: it exists in an adopter's
        // repo after install, so it is resolved against this repo's root instead.
        const base = rel.startsWith('.claude/') ? REPO_ROOT : datasetRoot
        if (!fileSystemService.existsSync(join(base, rel))) missing.push(`${file} -> ${rel}`)
      }
    }
    expect(
      missing,
      `shipped artifacts point at paths nobody receives:\n  ${missing.join('\n  ')}`,
    ).toEqual([])
  })

  it('no shipped artifact cites a decision record by filename', () => {
    // The dataset ships no decision-log entries and no `tech/adr/` content — `.keep` and one
    // unrelated example are the whole of it. So citing `2026-08-12-….md` or `adr-016-….md`
    // from a shipped file is broken BY CONSTRUCTION, no matter which record it names: the
    // adopter has none of them. The remedy is always the same — state the RULE inline, so it
    // stands on its own for a reader who has never seen this repo's decision log.
    const cited: string[] = []
    for (const file of listFiles(agentsDir)) {
      const src = fileSystemService.readFileSync(join(agentsDir, file))
      for (const m of src.matchAll(
        /\b(\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md|adr-\d{3}-[a-z0-9-]+\.md)/g,
      ))
        cited.push(`${file} -> ${m[1]}`)
    }
    expect(
      cited,
      `shipped artifacts cite decision records the dataset does not ship:\n  ${cited.join('\n  ')}`,
    ).toEqual([])
  })

  it('no shipped artifact cites this repo issue numbers where an adopter can read them', () => {
    // `#256` means nothing in an adopter's tracker — at best it resolves to an unrelated
    // issue of theirs, which is worse than a dangling reference.
    //
    const cited: string[] = []
    for (const file of listFiles(agentsDir)) {
      const src = fileSystemService.readFileSync(join(agentsDir, file))
      src.split('\n').forEach((line, i) => {
        // `#<number>` is the documented placeholder form and stays; a literal number does not.
        for (const m of line.matchAll(/(?:^|\s)#(\d{2,4})\b/g))
          cited.push(`${file}:${i + 1} -> #${m[1]}`)
      })
    }
    expect(
      cited,
      `shipped artifacts cite this repo's issues where an adopter reads them:\n  ${cited.join('\n  ')}`,
    ).toEqual([])
  })
})
